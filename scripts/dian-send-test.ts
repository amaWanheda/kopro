import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";

import { getDb } from "@/db/client";
import { invoiceDocuments, invoiceRequests, invoices, projects, staffMembers, staffProjectAccess, users } from "@/db/schema";
import type { ProjectSession } from "@/server/auth/staff-session";
import { safeErrorDetail } from "@/server/errors";
import { loadDianConfig } from "@/server/invoicing/dian-env";
import { DianServiceError, InvoicingError } from "@/server/invoicing/errors";
import { processInvoiceRequest } from "@/server/invoicing/requests";
import { signInvoice } from "@/server/invoicing/signing";
import { checkInvoiceStatus, sendInvoice } from "@/server/invoicing/submission";
import { hasXmllint, validateInvoiceXsd } from "@/server/invoicing/ubl/xsd-validate";

/**
 * Envío MANUAL de una factura al set de pruebas de la DIAN (habilitación):
 * firma si hace falta, valida el XML firmado contra los XSD, envía con
 * SendTestSetAsync y consulta el estado varias veces. Solo en desarrollo.
 * No imprime el XML, la cédula ni ningún secreto: solo estado y reglas.
 */

const USAGE = `Uso:
  pnpm dian:send-test <id de la factura>
  pnpm dian:send-test --payment <id del pago>   (crea la factura del pago si está pendiente)

Requisitos (en .env.local): DIAN_ENVIRONMENT=habilitacion, DIAN_SOFTWARE_ID, DIAN_SOFTWARE_PIN,
DIAN_TEST_SET_ID, DIAN_TEST_TECHNICAL_KEY, DIAN_CERT_P12_BASE64, DIAN_CERT_PASSWORD y PII_ENCRYPTION_KEY.
Con --payment, el pago debe estar aprobado (tiene su solicitud de factura). El residente que pagó
debe tener la cédula cifrada.`;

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
    options: { help: { type: "boolean" }, payment: { type: "string" } },
  });
  const byPayment = values.payment !== undefined;
  if (values.help || (byPayment ? positionals.length !== 0 : positionals.length !== 1)) {
    console.log(USAGE);
    process.exit(values.help ? 0 : 1);
  }
  if (process.env.NODE_ENV === "production") fail("Este script solo se ejecuta en desarrollo.");
  if (process.env.DIAN_ENVIRONMENT !== "habilitacion") fail("Este script solo envía al set de pruebas: DIAN_ENVIRONMENT debe ser habilitacion.");
  const id = z.uuid().safeParse(byPayment ? values.payment : positionals[0]);
  if (!id.success) fail(`El id ${byPayment ? "del pago" : "de la factura"} no es un UUID válido.`);

  const config = loadDianConfig();
  if (!config.testSetId) fail("Configuración DIAN incompleta: faltan DIAN_TEST_SET_ID.");
  if (!hasXmllint()) fail("Falta xmllint (libxml2) para validar el XML contra los XSD antes de enviarlo.");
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
  const xsd = validateInvoiceXsd(document.content);
  if (!xsd.ok) {
    console.error("El XML firmado no valida contra los XSD de la DIAN. No se envía:");
    for (const error of xsd.errors.slice(0, 20)) console.error(`  - ${error}`);
    process.exit(1);
  }
  console.log(`XSD: válido (${xsd.knownDefects} avisos del defecto conocido del XSD en ProviderID/AuthorizationProviderID).`);

  const [current] = await db.select({ dianStatus: invoices.dianStatus }).from(invoices).where(eq(invoices.id, invoiceId));
  let result;
  if (current?.dianStatus === "signed") {
    console.log("Enviando con SendTestSetAsync…");
    result = await sendInvoice(db, session, invoiceId, { config });
    console.log(`Respuesta: ${result.status}`);
  }

  for (let attempt = 1; attempt <= POLL_ATTEMPTS && (!result || result.status === "sent"); attempt++) {
    await sleep(attempt === 1 ? 3_000 : POLL_DELAY_MS);
    try {
      result = await checkInvoiceStatus(db, session, invoiceId, { config });
    } catch (error) {
      if (error instanceof DianServiceError && error.retryable) {
        console.log(`Consulta ${attempt}/${POLL_ATTEMPTS}: ${error.message}`);
        continue;
      }
      throw error;
    }
    console.log(`Consulta ${attempt}/${POLL_ATTEMPTS}: ${result.status}`);
  }

  const final = result?.status ?? current?.dianStatus;
  console.log(`\nEstado final: ${final}`);
  if (result && result.messages.length > 0) {
    console.log("Reglas y mensajes de la DIAN:");
    for (const message of result.messages) console.log(`  - ${message}`);
  }
  if (final === "sent") console.log("La DIAN aún no ha procesado el envío: vuelve a ejecutar el script más tarde para consultar.");
  process.exit(final === "accepted" ? 0 : 1);
}

main().catch((error: unknown) => fail(describeError(error)));
