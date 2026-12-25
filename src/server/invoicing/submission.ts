import "server-only";

import { createHash } from "node:crypto";

import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { parseInvoiceIssuer } from "@/config/fiscal";
import { WRITE_ROLES } from "@/config/roles";
import { type DIAN_OPERATIONS, type DIAN_STATUSES, dianSubmissions, invoiceDocuments, invoices } from "@/db/schema";
import { toBogotaDay } from "@/lib/dates";
import { splitNit } from "@/lib/nit";

import { recordAudit } from "../audit";
import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { UserError } from "../errors";
import { withNamedLocks } from "../named-lock";
import { assertRole } from "../session";
import { inTransaction } from "../transaction";

import { alertInvoiceFailure } from "./alerts";
import { DianClient, type DianResult } from "./dian/client";
import { dianFileNames, nextDianFileSequence } from "./dian/file-names";
import { isAlreadyProcessed, rejectionSummary } from "./dian/messages";
import { zipSingleFile } from "./dian/zip";
import type { DianConfig } from "./dian-env";
import { DianServiceError, InvoicingError } from "./errors";
import { signingCredentials } from "./signing";

type DianStatus = (typeof DIAN_STATUSES)[number];
type Operation = (typeof DIAN_OPERATIONS)[number];

export type DianSubmissionOptions = {
  /** Configuración DIAN (con el certificado); por defecto, la de las variables de entorno. */
  config?: DianConfig;
  /** Datos fiscales del emisor (para el NIT del nombre del archivo). */
  issuer?: unknown;
  /** Solo pruebas: URL del servicio simulado. */
  endpoint?: string;
  timeoutMs?: number;
  now?: Date;
};

export type DianOutcome = "accepted" | "rejected" | "pending";

/**
 * Resultado de una respuesta `DianResponse` (anexo 7.10-7.12): válida con código
 * 00, rechazada con 99. Cualquier otro código (66 NSU no encontrado, 90 trackId
 * no encontrado, en proceso…) se toma como pendiente: no se cambia el estado.
 */
export function dianOutcome(result: DianResult): DianOutcome {
  const code = result.statusCode?.replace(/^0+(?=\d)/, "") ?? null;
  if (result.isValid === true && code === "0") return "accepted";
  if (result.isValid === false && code === "99") return "rejected";
  return "pending";
}

type SubmissionRecord = {
  operation: Operation;
  fileName?: string | null;
  trackId: string | null;
  isValid: boolean | null;
  responseCode: string | null;
  statusDescription: string | null;
  messages: string[];
};

const record = (operation: Operation, result: DianResult, extra: Partial<SubmissionRecord> = {}): SubmissionRecord => ({
  operation,
  trackId: result.documentKey,
  isValid: result.isValid,
  responseCode: result.statusCode,
  statusDescription: result.statusDescription ?? result.statusMessage,
  messages: result.errors,
  ...extra,
});

type Target = { projectId: string; invoiceId: string; lotId: string; label: string };

async function loadTarget(db: Db, session: ProjectSession, invoiceId: unknown): Promise<Target> {
  assertRole(session, WRITE_ROLES);
  const id = z.uuid().parse(invoiceId);
  const [invoice] = await db
    .select({ lotId: invoices.lotId, prefix: invoices.prefix, number: invoices.number })
    .from(invoices)
    .where(and(eq(invoices.projectId, session.projectId), eq(invoices.id, id)));
  if (!invoice) throw new UserError("La factura no existe en este proyecto.");
  return { projectId: session.projectId, invoiceId: id, lotId: invoice.lotId, label: `${invoice.prefix}${invoice.number}` };
}

const scopeOf = (t: Target) => and(eq(invoices.projectId, t.projectId), eq(invoices.id, t.invoiceId));

/**
 * Serializa el envío y la consulta de una misma factura entre procesos sin
 * tener una transacción abierta durante la llamada a la DIAN: el bloqueo con
 * nombre vive en una conexión aparte; las escrituras van en transacciones cortas.
 */
async function exclusively<T>(db: Db, target: Target, work: () => Promise<T>): Promise<T> {
  return db.transaction((lockTx) => withNamedLocks(lockTx, [`dian:${target.invoiceId}`], work));
}

/** Los errores que no se arreglan reintentando se alertan; los reintentables, no (los reintenta Inngest). */
async function alertUnlessRetryable(db: Db, target: Target, error: unknown): Promise<void> {
  if (!(error instanceof InvoicingError)) return;
  if (error instanceof DianServiceError && error.retryable) return;
  await alertInvoiceFailure(db, target, error);
}

async function insertSubmissions(tx: Db, target: Target, records: SubmissionRecord[], at: Date): Promise<void> {
  if (records.length === 0) return;
  await tx.insert(dianSubmissions).values(
    // Un milisegundo por llamada para conservar el orden de las llamadas de un mismo envío.
    records.map((r, index) => ({
      projectId: target.projectId,
      invoiceId: target.invoiceId,
      operation: r.operation,
      submittedAt: new Date(at.getTime() + index),
      fileName: r.fileName ?? null,
      trackId: r.trackId?.slice(0, 100) ?? null,
      isValid: r.isValid,
      responseCode: r.responseCode?.slice(0, 20) ?? null,
      statusDescription: r.statusDescription?.slice(0, 1000) ?? null,
      responseMessages: r.messages,
    })),
  );
}

/** Aplica el resultado final de la DIAN dentro de la transacción del llamador. */
async function applyOutcome(
  tx: Db,
  session: ProjectSession,
  target: Target,
  outcome: DianOutcome,
  result: DianResult | null,
  messages: string[],
): Promise<void> {
  if (outcome === "pending") return;
  await tx.update(invoices).set({ dianStatus: outcome }).where(scopeOf(target));
  let documentId: string | null = null;
  if (outcome === "accepted" && result?.applicationResponse) {
    documentId = crypto.randomUUID();
    const content = result.applicationResponse;
    await tx.insert(invoiceDocuments).values({
      id: documentId,
      projectId: target.projectId,
      invoiceId: target.invoiceId,
      kind: "application_response",
      content,
      sha256: createHash("sha256").update(content, "utf8").digest("hex"),
    });
  }
  await recordAudit(tx, session, {
    projectId: target.projectId,
    action: outcome === "accepted" ? "invoice.accepted" : "invoice.rejected",
    entityType: "invoice",
    entityId: target.invoiceId,
    before: { dianStatus: "sent" },
    after: {
      dianStatus: outcome,
      statusCode: result?.statusCode ?? null,
      ...(documentId ? { applicationResponse: documentId } : {}),
      ...(outcome === "rejected" ? { rules: messages.slice(0, 50) } : {}),
    },
  });
}

async function alertRejection(db: Db, target: Target, outcome: DianOutcome, messages: string[]): Promise<void> {
  if (outcome !== "rejected") return;
  await alertInvoiceFailure(db, target, new InvoicingError("dian_rejected", `La DIAN la rechazó: ${rejectionSummary(messages)}`));
}

function client(config: DianConfig, options: DianSubmissionOptions): DianClient {
  const { credentials } = signingCredentials(config);
  return new DianClient({
    environment: config.environment,
    credentials,
    endpoint: options.endpoint,
    timeoutMs: options.timeoutMs,
    now: () => options.now ?? new Date(),
  });
}

function loadConfig(options: DianSubmissionOptions): DianConfig {
  return signingCredentials(options.config).config;
}

export type DianSubmissionResult = { invoiceId: string; status: DianStatus; changed: boolean; messages: string[] };

/**
 * Envía a la DIAN una factura firmada: comprime el XML firmado (nombres del
 * anexo 6.5.7-6.5.8) y lo envía según el ambiente: habilitación con
 * `SendTestSetAsync` (set de pruebas) y producción con `SendBillSync`. Guarda
 * cada respuesta en `dian_submissions` y pasa la factura a `sent` (con
 * `SendBillSync`, de una vez a `accepted` o `rejected` si la DIAN ya decidió).
 *
 * Idempotente: solo envía facturas `signed`; si la DIAN responde «Documento
 * procesado anteriormente» (regla 90), consulta `GetStatus` por CUFE. Un fallo
 * de red no cambia nada y lanza un `DianServiceError` reintentable.
 */
export async function sendInvoice(
  db: Db,
  session: ProjectSession,
  invoiceId: unknown,
  options: DianSubmissionOptions = {},
): Promise<DianSubmissionResult> {
  const target = await loadTarget(db, session, invoiceId);
  try {
    const config = loadConfig(options);
    return await exclusively(db, target, async () => {
      const [invoice] = await db
        .select({ dianStatus: invoices.dianStatus, cufe: invoices.cufe })
        .from(invoices)
        .where(scopeOf(target));
      if (!invoice) throw new UserError("La factura no existe en este proyecto.");
      if (invoice.dianStatus === "draft") {
        throw new InvoicingError("inconsistent_data", "La factura debe estar firmada antes de enviarla a la DIAN.");
      }
      if (invoice.dianStatus !== "signed") return { invoiceId: target.invoiceId, status: invoice.dianStatus, changed: false, messages: [] };
      if (!invoice.cufe) throw new InvoicingError("inconsistent_data", "La factura firmada no tiene CUFE.");
      const cufe = invoice.cufe;

      const [signed] = await db
        .select({ content: invoiceDocuments.content })
        .from(invoiceDocuments)
        .where(and(eq(invoiceDocuments.invoiceId, target.invoiceId), eq(invoiceDocuments.kind, "signed_xml")));
      if (!signed) throw new InvoicingError("inconsistent_data", "Falta el XML firmado de la factura.");

      const issuer = options.issuer === undefined ? parseInvoiceIssuer() : parseInvoiceIssuer(options.issuer);
      if (!issuer.ok) throw new InvoicingError("issuer_incomplete", `Datos fiscales del emisor incompletos: ${issuer.problems.join(" ")}`);
      const testSetId = config.testSetId;
      if (config.environment === "habilitacion" && !testSetId) {
        throw new InvoicingError("dian_config_incomplete", "Configuración DIAN incompleta: faltan DIAN_TEST_SET_ID.");
      }
      const dian = client(config, options);

      const now = options.now ?? new Date();
      const nit = splitNit(issuer.issuer.nit).number;
      const year = Number(toBogotaDay(now).slice(0, 4));
      const sequence = await inTransaction(db, (tx) => nextDianFileSequence(tx, nit, year));
      const names = dianFileNames(nit, year, sequence);
      const zip = zipSingleFile(names.xml, Buffer.from(signed.content, "utf8"), now);

      const records: SubmissionRecord[] = [];
      let outcome: DianOutcome = "pending";
      let final: DianResult | null = null;
      let messages: string[] = [];
      if (config.environment === "habilitacion" && testSetId) {
        const upload = await dian.sendTestSetAsync(names.zip, zip, testSetId);
        records.push({
          operation: "SendTestSetAsync",
          fileName: names.zip,
          trackId: upload.zipKey,
          isValid: null,
          responseCode: null,
          statusDescription: null,
          messages: upload.errors,
        });
        messages = upload.errors;
        // Sin ZipKey, el ZIP no pasó las validaciones iniciales (7.9.1): la DIAN no lo procesará.
        if (!upload.zipKey) outcome = "rejected";
      } else {
        const sent = await dian.sendBillSync(names.zip, zip);
        records.push(record("SendBillSync", sent, { fileName: names.zip }));
        final = sent;
        if (isAlreadyProcessed(sent.errors)) {
          final = await dian.getStatus(cufe);
          records.push(record("GetStatus", final, { trackId: cufe }));
        }
        outcome = dianOutcome(final);
        messages = final.errors;
      }

      await inTransaction(db, async (tx) => {
        await tx.select({ id: invoices.id }).from(invoices).where(scopeOf(target)).for("update");
        await insertSubmissions(tx, target, records, now);
        await tx.update(invoices).set({ dianStatus: "sent" }).where(scopeOf(target));
        await recordAudit(tx, session, {
          projectId: target.projectId,
          action: "invoice.sent",
          entityType: "invoice",
          entityId: target.invoiceId,
          before: { dianStatus: "signed" },
          after: { dianStatus: "sent", operations: records.map((r) => r.operation), fileName: names.zip, trackId: records[0]?.trackId ?? null },
        });
        await applyOutcome(tx, session, target, outcome, final, messages);
      });
      await alertRejection(db, target, outcome, messages);
      return { invoiceId: target.invoiceId, status: outcome === "pending" ? "sent" : outcome, changed: true, messages };
    });
  } catch (error) {
    await alertUnlessRetryable(db, target, error);
    throw error;
  }
}

/**
 * Consulta en la DIAN el estado de una factura enviada: con `GetStatusZip` por
 * el ZipKey si se envió al set de pruebas, o con `GetStatus` por CUFE. Válida:
 * pasa a `accepted` y guarda el ApplicationResponse. Rechazada: pasa a
 * `rejected`, guarda las reglas y alerta a la administración. Sin procesar
 * todavía: no cambia el estado. Un fallo de red lanza un error reintentable.
 */
export async function checkInvoiceStatus(
  db: Db,
  session: ProjectSession,
  invoiceId: unknown,
  options: DianSubmissionOptions = {},
): Promise<DianSubmissionResult> {
  const target = await loadTarget(db, session, invoiceId);
  try {
    const config = loadConfig(options);
    return await exclusively(db, target, async () => {
      const [invoice] = await db
        .select({ dianStatus: invoices.dianStatus, cufe: invoices.cufe })
        .from(invoices)
        .where(scopeOf(target));
      if (!invoice) throw new UserError("La factura no existe en este proyecto.");
      if (invoice.dianStatus === "accepted" || invoice.dianStatus === "rejected") {
        return { invoiceId: target.invoiceId, status: invoice.dianStatus, changed: false, messages: [] };
      }
      if (invoice.dianStatus !== "sent" || !invoice.cufe) {
        throw new InvoicingError("inconsistent_data", "La factura aún no se ha enviado a la DIAN.");
      }
      const cufe = invoice.cufe;
      const [lastSend] = await db
        .select({ operation: dianSubmissions.operation, trackId: dianSubmissions.trackId })
        .from(dianSubmissions)
        .where(
          and(
            eq(dianSubmissions.projectId, target.projectId),
            eq(dianSubmissions.invoiceId, target.invoiceId),
            inArray(dianSubmissions.operation, ["SendTestSetAsync", "SendBillSync"]),
          ),
        )
        .orderBy(desc(dianSubmissions.submittedAt), desc(dianSubmissions.createdAt))
        .limit(1);
      const dian = client(config, options);

      const records: SubmissionRecord[] = [];
      let result: DianResult | null;
      if (lastSend?.operation === "SendTestSetAsync" && lastSend.trackId) {
        const results = await dian.getStatusZip(lastSend.trackId);
        result = results.find((r) => r.documentKey === cufe) ?? (results.length === 1 ? (results[0] ?? null) : null);
        records.push(
          result
            ? record("GetStatusZip", result, { trackId: lastSend.trackId })
            : { operation: "GetStatusZip", trackId: lastSend.trackId, isValid: null, responseCode: null, statusDescription: null, messages: [] },
        );
      } else {
        result = await dian.getStatus(cufe);
        records.push(record("GetStatus", result, { trackId: cufe }));
      }
      if (result && isAlreadyProcessed(result.errors)) {
        result = await dian.getStatus(cufe);
        records.push(record("GetStatus", result, { trackId: cufe }));
      }
      const outcome = result ? dianOutcome(result) : "pending";
      const messages = result?.errors ?? [];
      const now = options.now ?? new Date();

      await inTransaction(db, async (tx) => {
        const [locked] = await tx
          .select({ dianStatus: invoices.dianStatus })
          .from(invoices)
          .where(scopeOf(target))
          .for("update");
        await insertSubmissions(tx, target, records, now);
        if (locked?.dianStatus === "sent") await applyOutcome(tx, session, target, outcome, result, messages);
      });
      await alertRejection(db, target, outcome, messages);
      return {
        invoiceId: target.invoiceId,
        status: outcome === "pending" ? "sent" : outcome,
        changed: outcome !== "pending",
        messages,
      };
    });
  } catch (error) {
    await alertUnlessRetryable(db, target, error);
    throw error;
  }
}
