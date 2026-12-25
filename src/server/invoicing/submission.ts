import "server-only";

import { createHash } from "node:crypto";

import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { parseInvoiceIssuer } from "@/config/fiscal";
import {
  creditNoteDocuments,
  creditNotes,
  type DIAN_OPERATIONS,
  type DIAN_STATUSES,
  dianSubmissions,
  invoiceDocuments,
  invoices,
} from "@/db/schema";
import { toBogotaDay } from "@/lib/dates";
import { splitNit } from "@/lib/nit";

import type { Db } from "../auth/types";
import { UserError } from "../errors";
import { withNamedLocks } from "../named-lock";
import { inTransaction } from "../transaction";

import { assertInvoicingActor, type InvoicingActor, recordInvoicingAudit } from "./actor";
import { alertInvoiceFailure } from "./alerts";
import { DianClient, type DianResult } from "./dian/client";
import { dianFileNames, nextDianFileSequence } from "./dian/file-names";
import { isAlreadyProcessed, rejectionSummary } from "./dian/messages";
import { zipSingleFile } from "./dian/zip";
import type { DianConfig, DianHabilitacionMethod } from "./dian-env";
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
  /**
   * Método de envío en habilitación: `set` (`SendTestSetAsync`) o `sync`
   * (`SendBillSync`, que el anexo 1.9, 7.10, también ofrece en habilitación).
   * Por defecto, el de `DIAN_HABILITACION_METHOD` (`sync`). En producción siempre `SendBillSync`.
   */
  habilitacionMethod?: DianHabilitacionMethod;
  /**
   * Consulta el estado siempre con `GetStatus` por CUFE/CUDE, aunque el envío
   * fuera al set de pruebas. Por defecto, sí cuando el método es `sync`.
   */
  statusByDocumentKey?: boolean;
};

/** Reenvíos como máximo del mismo XML firmado cuando la DIAN dice que no lo tiene (código 66). */
export const MAX_DIAN_RESENDS = 3;

const SEND_OPERATIONS = ["SendTestSetAsync", "SendBillSync"] as const satisfies readonly Operation[];

const methodOf = (config: DianConfig, options: DianSubmissionOptions): DianHabilitacionMethod =>
  options.habilitacionMethod ?? config.habilitacionMethod;

/** Código 66 de `DianResponse` (anexo 7.10-7.12): la DIAN no tiene registro del documento. */
export function dianNotFound(result: DianResult | null): boolean {
  return result?.statusCode?.replace(/^0+(?=\d)/, "") === "66";
}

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

type DocumentKind = "invoice" | "credit_note";

/** Factura o nota crédito: comparten el envío, la consulta y su registro. */
type Target = { kind: DocumentKind; projectId: string; id: string; lotId: string; label: string };

const NAMES: Record<DocumentKind, { noun: string; missing: string; fileType: "fv" | "nc" }> = {
  invoice: { noun: "La factura", missing: "La factura no existe en este proyecto.", fileType: "fv" },
  credit_note: { noun: "La nota crédito", missing: "La nota crédito no existe en este proyecto.", fileType: "nc" },
};

async function loadTarget(db: Db, session: InvoicingActor, kind: DocumentKind, documentId: unknown): Promise<Target> {
  assertInvoicingActor(session);
  const id = z.uuid().parse(documentId);
  const table = kind === "invoice" ? invoices : creditNotes;
  const [row] = await db
    .select({ lotId: table.lotId, prefix: table.prefix, number: table.number })
    .from(table)
    .where(and(eq(table.projectId, session.projectId), eq(table.id, id)));
  if (!row) throw new UserError(NAMES[kind].missing);
  return { kind, projectId: session.projectId, id, lotId: row.lotId, label: `${row.prefix}${row.number}` };
}

/** Estado y código único (CUFE o CUDE) del documento; con `lock`, bloqueado en la transacción. */
async function documentState(db: Db, target: Target, lock = false): Promise<{ dianStatus: DianStatus; key: string | null } | undefined> {
  if (target.kind === "invoice") {
    const query = db
      .select({ dianStatus: invoices.dianStatus, key: invoices.cufe })
      .from(invoices)
      .where(and(eq(invoices.projectId, target.projectId), eq(invoices.id, target.id)));
    return (await (lock ? query.for("update") : query))[0];
  }
  const query = db
    .select({ dianStatus: creditNotes.dianStatus, key: creditNotes.cude })
    .from(creditNotes)
    .where(and(eq(creditNotes.projectId, target.projectId), eq(creditNotes.id, target.id)));
  return (await (lock ? query.for("update") : query))[0];
}

async function setStatus(tx: Db, target: Target, dianStatus: DianStatus): Promise<void> {
  if (target.kind === "invoice") {
    await tx.update(invoices).set({ dianStatus }).where(and(eq(invoices.projectId, target.projectId), eq(invoices.id, target.id)));
  } else {
    await tx.update(creditNotes).set({ dianStatus }).where(and(eq(creditNotes.projectId, target.projectId), eq(creditNotes.id, target.id)));
  }
}

async function signedXmlOf(db: Db, target: Target): Promise<string | undefined> {
  if (target.kind === "invoice") {
    const [row] = await db
      .select({ content: invoiceDocuments.content })
      .from(invoiceDocuments)
      .where(and(eq(invoiceDocuments.invoiceId, target.id), eq(invoiceDocuments.kind, "signed_xml")));
    return row?.content;
  }
  const [row] = await db
    .select({ content: creditNoteDocuments.content })
    .from(creditNoteDocuments)
    .where(and(eq(creditNoteDocuments.creditNoteId, target.id), eq(creditNoteDocuments.kind, "signed_xml")));
  return row?.content;
}

async function insertApplicationResponse(tx: Db, target: Target, content: string): Promise<string> {
  const id = crypto.randomUUID();
  const sha256 = createHash("sha256").update(content, "utf8").digest("hex");
  if (target.kind === "invoice") {
    await tx.insert(invoiceDocuments).values({ id, projectId: target.projectId, invoiceId: target.id, kind: "application_response", content, sha256 });
  } else {
    await tx.insert(creditNoteDocuments).values({ id, projectId: target.projectId, creditNoteId: target.id, kind: "application_response", content, sha256 });
  }
  return id;
}

const alertSubject = (t: Target) =>
  t.kind === "invoice"
    ? { projectId: t.projectId, lotId: t.lotId, invoiceId: t.id, label: t.label }
    : { projectId: t.projectId, lotId: t.lotId, creditNoteId: t.id, label: t.label };

const documentColumn = (t: Target) => (t.kind === "invoice" ? dianSubmissions.invoiceId : dianSubmissions.creditNoteId);

/**
 * Serializa el envío y la consulta de una misma factura entre procesos sin
 * tener una transacción abierta durante la llamada a la DIAN: el bloqueo con
 * nombre vive en una conexión aparte; las escrituras van en transacciones cortas.
 */
async function exclusively<T>(db: Db, target: Target, work: () => Promise<T>): Promise<T> {
  return db.transaction((lockTx) => withNamedLocks(lockTx, [`dian:${target.id}`], work));
}

/** Los errores que no se arreglan reintentando se alertan; los reintentables, no (los reintenta Inngest). */
async function alertUnlessRetryable(db: Db, target: Target, error: unknown): Promise<void> {
  if (!(error instanceof InvoicingError)) return;
  if (error instanceof DianServiceError && error.retryable) return;
  await alertInvoiceFailure(db, alertSubject(target), error);
}

async function insertSubmissions(tx: Db, target: Target, records: SubmissionRecord[], at: Date): Promise<void> {
  if (records.length === 0) return;
  await tx.insert(dianSubmissions).values(
    // Un milisegundo por llamada para conservar el orden de las llamadas de un mismo envío.
    records.map((r, index) => ({
      projectId: target.projectId,
      invoiceId: target.kind === "invoice" ? target.id : null,
      creditNoteId: target.kind === "credit_note" ? target.id : null,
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
  session: InvoicingActor,
  target: Target,
  outcome: DianOutcome,
  result: DianResult | null,
  messages: string[],
): Promise<void> {
  if (outcome === "pending") return;
  await setStatus(tx, target, outcome);
  let documentId: string | null = null;
  if (outcome === "accepted" && result?.applicationResponse) {
    documentId = await insertApplicationResponse(tx, target, result.applicationResponse);
  }
  await recordInvoicingAudit(tx, session, {
    projectId: target.projectId,
    action: `${target.kind}.${outcome}`,
    entityType: target.kind,
    entityId: target.id,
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
  await alertInvoiceFailure(db, alertSubject(target), new InvoicingError("dian_rejected", `La DIAN la rechazó: ${rejectionSummary(messages)}`));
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
export type CreditNoteSubmissionResult = { creditNoteId: string; status: DianStatus; changed: boolean; messages: string[] };
type SubmissionOutcome = { status: DianStatus; changed: boolean; messages: string[] };

/**
 * Envía a la DIAN una factura firmada: comprime el XML firmado (nombres del
 * anexo 6.5.7-6.5.8) y lo envía según el ambiente: producción con
 * `SendBillSync`; habilitación con `SendBillSync` o, con el método `set`, con
 * `SendTestSetAsync` (set de pruebas). Guarda
 * cada respuesta en `dian_submissions` y pasa la factura a `sent` (con
 * `SendBillSync`, de una vez a `accepted` o `rejected` si la DIAN ya decidió).
 *
 * Idempotente: solo envía facturas `signed`; si la DIAN responde «Documento
 * procesado anteriormente» (regla 90), consulta `GetStatus` por CUFE. Un fallo
 * de red no cambia nada y lanza un `DianServiceError` reintentable.
 */
export async function sendInvoice(
  db: Db,
  session: InvoicingActor,
  invoiceId: unknown,
  options: DianSubmissionOptions = {},
): Promise<DianSubmissionResult> {
  const target = await loadTarget(db, session, "invoice", invoiceId);
  return { invoiceId: target.id, ...(await sendDocument(db, session, target, options)) };
}

/** Envía a la DIAN una nota crédito firmada, igual que `sendInvoice` (archivo `nc…`). */
export async function sendCreditNote(
  db: Db,
  session: InvoicingActor,
  creditNoteId: unknown,
  options: DianSubmissionOptions = {},
): Promise<CreditNoteSubmissionResult> {
  const target = await loadTarget(db, session, "credit_note", creditNoteId);
  return { creditNoteId: target.id, ...(await sendDocument(db, session, target, options)) };
}

type Transmission = {
  records: SubmissionRecord[];
  outcome: DianOutcome;
  final: DianResult | null;
  messages: string[];
  fileName: string;
};

/**
 * Comprime el XML firmado tal cual (sin volver a firmarlo: mismos bytes, fecha,
 * número y CUFE/CUDE) con un nombre de archivo nuevo, porque el consecutivo del
 * nombre corresponde a cada envío del .zip (anexo 6.5.7-6.5.8), y lo envía según
 * el ambiente y el método. No escribe el resultado: lo devuelve al llamador.
 */
async function transmit(
  db: Db,
  target: Target,
  config: DianConfig,
  options: DianSubmissionOptions,
  signed: string,
  key: string,
  now: Date,
): Promise<Transmission> {
  const issuer = options.issuer === undefined ? parseInvoiceIssuer() : parseInvoiceIssuer(options.issuer);
  if (!issuer.ok) throw new InvoicingError("issuer_incomplete", `Datos fiscales del emisor incompletos: ${issuer.problems.join(" ")}`);
  const useTestSet = config.environment === "habilitacion" && methodOf(config, options) === "set";
  const testSetId = config.testSetId;
  if (useTestSet && !testSetId) {
    throw new InvoicingError("dian_config_incomplete", "Configuración DIAN incompleta: faltan DIAN_TEST_SET_ID.");
  }
  const dian = client(config, options);

  const nit = splitNit(issuer.issuer.nit).number;
  const year = Number(toBogotaDay(now).slice(0, 4));
  const fileType = NAMES[target.kind].fileType;
  const sequence = await inTransaction(db, (tx) => nextDianFileSequence(tx, nit, year, fileType));
  const names = dianFileNames(nit, year, sequence, fileType);
  const zip = zipSingleFile(names.xml, Buffer.from(signed, "utf8"), now);

  if (useTestSet && testSetId) {
    const upload = await dian.sendTestSetAsync(names.zip, zip, testSetId);
    return {
      records: [
        {
          operation: "SendTestSetAsync",
          fileName: names.zip,
          trackId: upload.zipKey,
          isValid: null,
          responseCode: null,
          statusDescription: null,
          messages: upload.errors,
        },
      ],
      // Sin ZipKey, el ZIP no pasó las validaciones iniciales (7.9.1): la DIAN no lo procesará.
      outcome: upload.zipKey ? "pending" : "rejected",
      final: null,
      messages: upload.errors,
      fileName: names.zip,
    };
  }
  const records: SubmissionRecord[] = [];
  const sent = await dian.sendBillSync(names.zip, zip);
  records.push(record("SendBillSync", sent, { fileName: names.zip }));
  let final = sent;
  if (isAlreadyProcessed(sent.errors)) {
    final = await dian.getStatus(key);
    records.push(record("GetStatus", final, { trackId: key }));
  }
  return { records, outcome: dianOutcome(final), final, messages: final.errors, fileName: names.zip };
}

async function sendDocument(db: Db, session: InvoicingActor, target: Target, options: DianSubmissionOptions): Promise<SubmissionOutcome> {
  const { noun } = NAMES[target.kind];
  try {
    const config = loadConfig(options);
    return await exclusively(db, target, async () => {
      const doc = await documentState(db, target);
      if (!doc) throw new UserError(NAMES[target.kind].missing);
      if (doc.dianStatus === "draft") {
        throw new InvoicingError("inconsistent_data", `${noun} debe estar firmada antes de enviarla a la DIAN.`);
      }
      if (doc.dianStatus !== "signed") return { status: doc.dianStatus, changed: false, messages: [] };
      if (!doc.key) throw new InvoicingError("inconsistent_data", `${noun} firmada no tiene su código único.`);
      const key = doc.key;

      const signed = await signedXmlOf(db, target);
      if (!signed) throw new InvoicingError("inconsistent_data", `Falta el XML firmado de ${noun.toLowerCase()}.`);

      const now = options.now ?? new Date();
      const { records, outcome, final, messages, fileName } = await transmit(db, target, config, options, signed, key, now);

      await inTransaction(db, async (tx) => {
        await documentState(tx, target, true);
        await insertSubmissions(tx, target, records, now);
        await setStatus(tx, target, "sent");
        await recordInvoicingAudit(tx, session, {
          projectId: target.projectId,
          action: `${target.kind}.sent`,
          entityType: target.kind,
          entityId: target.id,
          before: { dianStatus: "signed" },
          after: { dianStatus: "sent", operations: records.map((r) => r.operation), fileName, trackId: records[0]?.trackId ?? null },
        });
        await applyOutcome(tx, session, target, outcome, final, messages);
      });
      await alertRejection(db, target, outcome, messages);
      return { status: outcome === "pending" ? "sent" : outcome, changed: true, messages };
    });
  } catch (error) {
    await alertUnlessRetryable(db, target, error);
    throw error;
  }
}

/**
 * Consulta en la DIAN el estado de una factura enviada: con `GetStatusZip` por
 * el ZipKey si se envió al set de pruebas (y el método sigue siendo `set`), o
 * con `GetStatus` por CUFE. Si la DIAN no la tiene (código 66), se reenvía el
 * mismo XML firmado, hasta `MAX_DIAN_RESENDS` veces (`resendDocument`). Válida:
 * pasa a `accepted` y guarda el ApplicationResponse. Rechazada: pasa a
 * `rejected`, guarda las reglas y alerta a la administración. Sin procesar
 * todavía: no cambia el estado. Un fallo de red lanza un error reintentable.
 */
export async function checkInvoiceStatus(
  db: Db,
  session: InvoicingActor,
  invoiceId: unknown,
  options: DianSubmissionOptions = {},
): Promise<DianSubmissionResult> {
  const target = await loadTarget(db, session, "invoice", invoiceId);
  return { invoiceId: target.id, ...(await checkDocumentStatus(db, session, target, options)) };
}

/** Consulta en la DIAN el estado de una nota crédito enviada, igual que `checkInvoiceStatus`. */
export async function checkCreditNoteStatus(
  db: Db,
  session: InvoicingActor,
  creditNoteId: unknown,
  options: DianSubmissionOptions = {},
): Promise<CreditNoteSubmissionResult> {
  const target = await loadTarget(db, session, "credit_note", creditNoteId);
  return { creditNoteId: target.id, ...(await checkDocumentStatus(db, session, target, options)) };
}

async function checkDocumentStatus(
  db: Db,
  session: InvoicingActor,
  target: Target,
  options: DianSubmissionOptions,
): Promise<SubmissionOutcome> {
  try {
    const config = loadConfig(options);
    return await exclusively(db, target, async () => {
      const doc = await documentState(db, target);
      if (!doc) throw new UserError(NAMES[target.kind].missing);
      if (doc.dianStatus === "accepted" || doc.dianStatus === "rejected") {
        return { status: doc.dianStatus, changed: false, messages: [] };
      }
      if (doc.dianStatus !== "sent" || !doc.key) {
        throw new InvoicingError("inconsistent_data", `${NAMES[target.kind].noun} aún no se ha enviado a la DIAN.`);
      }
      const key = doc.key;
      const sends = await db
        .select({ operation: dianSubmissions.operation, trackId: dianSubmissions.trackId })
        .from(dianSubmissions)
        .where(
          and(
            eq(dianSubmissions.projectId, target.projectId),
            eq(documentColumn(target), target.id),
            inArray(dianSubmissions.operation, SEND_OPERATIONS),
          ),
        )
        .orderBy(desc(dianSubmissions.submittedAt), desc(dianSubmissions.createdAt));
      const lastSend = sends[0];
      const dian = client(config, options);
      const byDocumentKey = options.statusByDocumentKey ?? methodOf(config, options) === "sync";

      const records: SubmissionRecord[] = [];
      let result: DianResult | null;
      if (!byDocumentKey && lastSend?.operation === "SendTestSetAsync" && lastSend.trackId) {
        const results = await dian.getStatusZip(lastSend.trackId);
        result = results.find((r) => r.documentKey === key) ?? (results.length === 1 ? (results[0] ?? null) : null);
        records.push(
          result
            ? record("GetStatusZip", result, { trackId: lastSend.trackId })
            : { operation: "GetStatusZip", trackId: lastSend.trackId, isValid: null, responseCode: null, statusDescription: null, messages: [] },
        );
      } else {
        result = await dian.getStatus(key);
        records.push(record("GetStatus", result, { trackId: key }));
      }
      if (result && isAlreadyProcessed(result.errors)) {
        result = await dian.getStatus(key);
        records.push(record("GetStatus", result, { trackId: key }));
      }
      const now = options.now ?? new Date();

      if (dianNotFound(result)) {
        return await resendDocument(db, session, target, { config, options, key, records, resends: Math.max(0, sends.length - 1), now });
      }

      const outcome = result ? dianOutcome(result) : "pending";
      const messages = result?.errors ?? [];
      await inTransaction(db, async (tx) => {
        const locked = await documentState(tx, target, true);
        await insertSubmissions(tx, target, records, now);
        if (locked?.dianStatus === "sent") await applyOutcome(tx, session, target, outcome, result, messages);
      });
      await alertRejection(db, target, outcome, messages);
      return { status: outcome === "pending" ? "sent" : outcome, changed: outcome !== "pending", messages };
    });
  } catch (error) {
    await alertUnlessRetryable(db, target, error);
    throw error;
  }
}

/**
 * La DIAN no tiene registro de un documento enviado (código 66): se reenvía el
 * MISMO XML firmado guardado, sin volver a firmarlo ni cambiar fecha, número ni
 * CUFE/CUDE. La consulta, el reenvío y su respuesta quedan en `dian_submissions`
 * y el reenvío en `audit_log`. Si la DIAN responde que ya lo procesó (regla 90),
 * `transmit` lo consulta por CUFE/CUDE. Tras `MAX_DIAN_RESENDS` reenvíos se deja
 * de reenviar y se lanza un error definitivo, que abre la alerta `invoice_failed`.
 */
async function resendDocument(
  db: Db,
  session: InvoicingActor,
  target: Target,
  context: { config: DianConfig; options: DianSubmissionOptions; key: string; records: SubmissionRecord[]; resends: number; now: Date },
): Promise<SubmissionOutcome> {
  const { config, options, key, records, resends, now } = context;
  const { noun } = NAMES[target.kind];
  if (resends >= MAX_DIAN_RESENDS) {
    await inTransaction(db, (tx) => insertSubmissions(tx, target, records, now));
    throw new InvoicingError(
      "dian_not_found",
      `La DIAN no la tiene registrada (código 66) después de ${MAX_DIAN_RESENDS} reenvíos del mismo XML firmado.`,
    );
  }
  const signed = await signedXmlOf(db, target);
  if (!signed) throw new InvoicingError("inconsistent_data", `Falta el XML firmado de ${noun.toLowerCase()}.`);
  const sent = await transmit(db, target, config, options, signed, key, now);
  const all = [...records, ...sent.records];

  await inTransaction(db, async (tx) => {
    const locked = await documentState(tx, target, true);
    await insertSubmissions(tx, target, all, now);
    await recordInvoicingAudit(tx, session, {
      projectId: target.projectId,
      action: `${target.kind}.resent`,
      entityType: target.kind,
      entityId: target.id,
      before: { dianStatus: "sent", statusCode: "66" },
      after: {
        attempt: resends + 1,
        operations: sent.records.map((r) => r.operation),
        fileName: sent.fileName,
        trackId: sent.records[0]?.trackId ?? null,
        statusCode: sent.final?.statusCode ?? null,
      },
    });
    if (locked?.dianStatus === "sent") await applyOutcome(tx, session, target, sent.outcome, sent.final, sent.messages);
  });
  await alertRejection(db, target, sent.outcome, sent.messages);
  return { status: sent.outcome === "pending" ? "sent" : sent.outcome, changed: true, messages: sent.messages };
}
