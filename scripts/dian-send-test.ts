import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";

import { getDb } from "@/db/client";
import {
  creditNoteDocuments,
  creditNotes,
  invoiceDocuments,
  invoiceRequests,
  invoices,
  projects,
  staffMembers,
  staffProjectAccess,
  users,
} from "@/db/schema";
import type { ProjectSession } from "@/server/auth/staff-session";
import { safeErrorDetail } from "@/server/errors";
import { type DianConfig, type DianHabilitacionMethod, loadDianConfig } from "@/server/invoicing/dian-env";
import { DianServiceError, InvoicingError } from "@/server/invoicing/errors";
import { processInvoiceRequest } from "@/server/invoicing/requests";
import { signCreditNote, signInvoice } from "@/server/invoicing/signing";
import { checkCreditNoteStatus, checkInvoiceStatus, sendCreditNote, sendInvoice } from "@/server/invoicing/submission";
import { hasXmllint, validateCreditNoteXsd, validateInvoiceXsd, type XsdValidation } from "@/server/invoicing/ubl/xsd-validate";

/**
 * Envío MANUAL de una factura o de una nota crédito al ambiente de habilitación de la DIAN:
 * firma si hace falta, valida el XML firmado contra los XSD, envía con el método
 * de DIAN_HABILITACION_METHOD (por defecto SendBillSync, que el anexo 1.9, 7.10,
 * ofrece también en habilitación; con set, SendTestSetAsync) y consulta el estado
 * varias veces. --sync y --set fuerzan un método. Si la DIAN no tiene el documento
 * (código 66), la consulta reenvía el mismo XML firmado. Solo en desarrollo.
 * No imprime el XML, la cédula ni ningún secreto: solo estado y reglas.
 */

const USAGE = `Uso:
  pnpm dian:send-test <id de la factura>
  pnpm dian:send-test --payment <id del pago>   (crea la factura del pago si está pendiente)
  pnpm dian:send-test --credit-note <id de la nota crédito>
  El método sale de DIAN_HABILITACION_METHOD (sync por defecto). Añade --sync para forzar
  SendBillSync (respuesta inmediata; las consultas van por CUFE/CUDE con GetStatus, también la
  de un documento ya enviado al set) o --set para forzar el set de pruebas (SendTestSetAsync).

Requisitos (en .env.local): DIAN_ENVIRONMENT=habilitacion, DIAN_SOFTWARE_ID, DIAN_SOFTWARE_PIN,
DIAN_TEST_SET_ID (solo con el método set), DIAN_TEST_TECHNICAL_KEY, DIAN_CERT_P12_BASE64, DIAN_CERT_PASSWORD y PII_ENCRYPTION_KEY.
Con --payment, el pago debe estar aprobado (tiene su solicitud de factura). El residente que pagó
debe tener la cédula cifrada. Con --credit-note, su factura debe estar aceptada por la DIAN.`;

/** Consultas a GetStatusZip: la DIAN suele procesar el set en segundos o pocos minutos. */
const POLL_ATTEMPTS = 10;
const POLL_DELAY_MS = 6_000;

function fail(message: string): never {
  console.error(`\n✗ ${message}`);
  process.exit(1);
}

/** Mensajes seguros: los de facturación ya vienen sin datos personales; los de la base, solo el código. */
function describeError(error: unknown): string {
  if (error instanceof InvoicingError) {
    return `${error.message}${error instanceof DianServiceError && error.retryable ? " (reintentable: vuelve a ejecutar el script)" : ""}`;
  }
  if (error instanceof Error && !error.message.startsWith("Failed query")) return error.message;
  return `Error inesperado: ${safeErrorDetail(error)}`;
}

/** Sesión del panel para el script: un admin (o superadmin) activo con acceso al proyecto de la factura. */
async function adminSession(projectId: string): Promise<ProjectSession> {
  const db = getDb();
  const [project] = await db.select({ name: projects.name }).from(projects).where(eq(projects.id, projectId));
  if (!project) fail("El proyecto de la factura no existe.");
  const candidates = await db
    .select({ userId: staffMembers.userId, role: staffMembers.role, name: users.name })
    .from(staffMembers)
    .innerJoin(users, eq(users.id, staffMembers.userId))
    .where(eq(staffMembers.status, "active"))
    .orderBy(asc(staffMembers.role));
  for (const candidate of candidates) {
    if (candidate.role === "superadmin") {
      return { authUserId: candidate.userId, userName: candidate.name, role: "superadmin", projectId, projectName: project.name };
    }
    if (candidate.role !== "admin") continue;
    const [access] = await db
      .select({ projectId: staffProjectAccess.projectId })
      .from(staffProjectAccess)
      .where(and(eq(staffProjectAccess.userId, candidate.userId), eq(staffProjectAccess.projectId, projectId)));
    if (access) return { authUserId: candidate.userId, userName: candidate.name, role: "admin", projectId, projectName: project.name };
  }
  fail("No hay un superadmin ni un admin activo con acceso al proyecto de la factura (pnpm admin:create).");
}

/** La factura del pago: si su solicitud sigue pendiente, la crea ahora (`processInvoiceRequest`). */
async function invoiceOfPayment(paymentId: string): Promise<string> {
  const db = getDb();
  const [request] = await db
    .select({ id: invoiceRequests.id, status: invoiceRequests.status, invoiceId: invoiceRequests.invoiceId })
    .from(invoiceRequests)
    .where(eq(invoiceRequests.paymentId, paymentId));
  if (!request) fail("El pago no existe o no tiene solicitud de factura (¿está aprobado?).");
  if (request.status === "done" && request.invoiceId) {
    console.log("La factura del pago ya estaba creada.");
    return request.invoiceId;
  }
  console.log("Creando la factura del pago…");
  const created = await processInvoiceRequest(db, request.id);
  console.log(`Factura ${created.prefix}${created.number} creada.`);
  return created.invoiceId;
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { help: { type: "boolean" }, payment: { type: "string" }, "credit-note": { type: "string" }, sync: { type: "boolean" }, set: { type: "boolean" } },
  });
  const forced: DianHabilitacionMethod | undefined = values.sync ? "sync" : values.set ? "set" : undefined;
  const dianOptions = (config: DianConfig) => ({ config, habilitacionMethod: forced ?? config.habilitacionMethod });
  const byPayment = values.payment !== undefined;
  const creditNote = values["credit-note"];
  const flagged = byPayment || creditNote !== undefined;
  if (values.help || (values.sync && values.set) || (byPayment && creditNote !== undefined) || (flagged ? positionals.length !== 0 : positionals.length !== 1)) {
    console.log(USAGE);
    process.exit(values.help ? 0 : 1);
  }
  if (process.env.NODE_ENV === "production") fail("Este script solo se ejecuta en desarrollo.");
  if (process.env.DIAN_ENVIRONMENT !== "habilitacion") fail("Este script solo envía a habilitación: DIAN_ENVIRONMENT debe ser habilitacion.");

  const config = loadDianConfig();
  const sync = (forced ?? config.habilitacionMethod) === "sync";
  const method = sync ? "SendBillSync" : "SendTestSetAsync";
  if (!sync && !config.testSetId) fail("Configuración DIAN incompleta: faltan DIAN_TEST_SET_ID.");
  if (!hasXmllint()) fail("Falta xmllint (libxml2) para validar el XML contra los XSD antes de enviarlo.");
  if (creditNote !== undefined) {
    const noteId = z.uuid().safeParse(creditNote);
    if (!noteId.success) fail("El id de la nota crédito no es un UUID válido.");
    return sendCreditNoteToTestSet(noteId.data, dianOptions(config), method);
  }
  const id = z.uuid().safeParse(byPayment ? values.payment : positionals[0]);
  if (!id.success) fail(`El id ${byPayment ? "del pago" : "de la factura"} no es un UUID válido.`);
  const invoiceId = byPayment ? await invoiceOfPayment(id.data) : id.data;

  const db = getDb();
  const [invoice] = await db
    .select({ projectId: invoices.projectId, prefix: invoices.prefix, number: invoices.number, dianStatus: invoices.dianStatus })
    .from(invoices)
    .where(eq(invoices.id, invoiceId));
  if (!invoice) fail("La factura no existe.");
  const label = `${invoice.prefix}${invoice.number}`;
  const session = await adminSession(invoice.projectId);
  console.log(`Factura ${label} · estado: ${invoice.dianStatus} · actúa: ${session.role}`);

  if (invoice.dianStatus === "draft") {
    console.log("Firmando…");
    const signed = await signInvoice(db, session, invoiceId, { config });
    console.log(`Firmada. CUFE: ${signed.cufe}`);
  }

  const [document] = await db
    .select({ content: invoiceDocuments.content })
    .from(invoiceDocuments)
    .where(and(eq(invoiceDocuments.invoiceId, invoiceId), eq(invoiceDocuments.kind, "signed_xml")));
  if (!document) fail("La factura no tiene XML firmado.");
  requireValidXsd(validateInvoiceXsd(document.content));

  const [current] = await db.select({ dianStatus: invoices.dianStatus }).from(invoices).where(eq(invoices.id, invoiceId));
  let result;
  if (current?.dianStatus === "signed") {
    console.log(`Enviando con ${method}…`);
    result = await sendInvoice(db, session, invoiceId, dianOptions(config));
    console.log(`Respuesta: ${result.status}`);
  }

  await pollAndFinish(result, current?.dianStatus, () => checkInvoiceStatus(db, session, invoiceId, dianOptions(config)));
}

function requireValidXsd(xsd: XsdValidation): void {
  if (!xsd.ok) {
    console.error("El XML firmado no valida contra los XSD de la DIAN. No se envía:");
    for (const error of xsd.errors.slice(0, 20)) console.error(`  - ${error}`);
    process.exit(1);
  }
  console.log(`XSD: válido (${xsd.knownDefects} avisos del defecto conocido del XSD en ProviderID/AuthorizationProviderID).`);
}

type Outcome = { status: string; messages: string[] };

/** Consulta el estado mientras siga en `sent`, imprime el resultado y termina el proceso. */
async function pollAndFinish(first: Outcome | undefined, current: string | undefined, check: () => Promise<Outcome>): Promise<never> {
  let result = first;
  for (let attempt = 1; attempt <= POLL_ATTEMPTS && (!result || result.status === "sent"); attempt++) {
    await sleep(attempt === 1 ? 3_000 : POLL_DELAY_MS);
    try {
      result = await check();
    } catch (error) {
      if (error instanceof DianServiceError && error.retryable) {
        console.log(`Consulta ${attempt}/${POLL_ATTEMPTS}: ${error.message}`);
        continue;
      }
      throw error;
    }
    console.log(`Consulta ${attempt}/${POLL_ATTEMPTS}: ${result.status}`);
  }

  const final = result?.status ?? current;
  console.log(`\nEstado final: ${final}`);
  if (result && result.messages.length > 0) {
    console.log("Reglas y mensajes de la DIAN:");
    for (const message of result.messages) console.log(`  - ${message}`);
  }
  if (final === "sent") console.log("La DIAN aún no ha procesado el envío: vuelve a ejecutar el script más tarde para consultar.");
  process.exit(final === "accepted" ? 0 : 1);
}

/** Nota crédito: firma si hace falta, valida contra el XSD de la nota, envía y consulta. */
async function sendCreditNoteToTestSet(
  creditNoteId: string,
  options: { config: DianConfig; habilitacionMethod: DianHabilitacionMethod },
  method: string,
): Promise<never> {
  const { config } = options;
  const db = getDb();
  const [note] = await db
    .select({
      projectId: creditNotes.projectId,
      prefix: creditNotes.prefix,
      number: creditNotes.number,
      dianStatus: creditNotes.dianStatus,
      invoiceStatus: invoices.dianStatus,
    })
    .from(creditNotes)
    .innerJoin(invoices, and(eq(invoices.projectId, creditNotes.projectId), eq(invoices.id, creditNotes.invoiceId)))
    .where(eq(creditNotes.id, creditNoteId));
  if (!note) fail("La nota crédito no existe.");
  if (note.invoiceStatus !== "accepted") fail("La factura de la nota crédito no está aceptada por la DIAN.");
  const session = await adminSession(note.projectId);
  console.log(`Nota crédito ${note.prefix}${note.number} · estado: ${note.dianStatus} · actúa: ${session.role}`);

  if (note.dianStatus === "draft") {
    console.log("Firmando…");
    const signed = await signCreditNote(db, session, creditNoteId, { config });
    console.log(`Firmada. CUDE: ${signed.cude}`);
  }
  const [document] = await db
    .select({ content: creditNoteDocuments.content })
    .from(creditNoteDocuments)
    .where(and(eq(creditNoteDocuments.creditNoteId, creditNoteId), eq(creditNoteDocuments.kind, "signed_xml")));
  if (!document) fail("La nota crédito no tiene XML firmado.");
  requireValidXsd(validateCreditNoteXsd(document.content));

  const [current] = await db.select({ dianStatus: creditNotes.dianStatus }).from(creditNotes).where(eq(creditNotes.id, creditNoteId));
  let result: Outcome | undefined;
  if (current?.dianStatus === "signed") {
    console.log(`Enviando con ${method}…`);
    result = await sendCreditNote(db, session, creditNoteId, options);
    console.log(`Respuesta: ${result.status}`);
  }
  return pollAndFinish(result, current?.dianStatus, () => checkCreditNoteStatus(db, session, creditNoteId, options));
}

main().catch((error: unknown) => fail(describeError(error)));
