import "server-only";

import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { STAFF_ROLES } from "@/config/roles";
import { creditNotes, invoices } from "@/db/schema";

import { recordAudit } from "../audit";
import type { ResidentSession } from "../auth/resident-session";
import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { UserError } from "../errors";
import { assertRole } from "../session";

import { systemInvoicingActor } from "./actor";
import { type AttachedDocumentOptions, customerFiles, type DocumentKind, ensureAttachedDocument } from "./documents";

/**
 * Descarga del PDF y del ZIP de las facturas y notas crédito aceptadas:
 * - El residente, solo las suyas: del proyecto y el lote de su sesión, y de las
 *   que es el adquiriente (el PDF lleva su nombre y su cédula). Nunca se usa un
 *   proyecto o un lote que llegue del cliente.
 * - La administración (admin, consejo, contador y superadmin), las de su proyecto.
 * Cada descarga queda en `audit_log` (sin datos personales). Un documento ajeno
 * responde igual que uno inexistente.
 */

export const DOWNLOAD_FORMATS = ["pdf", "zip"] as const;
export type DownloadFormat = (typeof DOWNLOAD_FORMATS)[number];

/** Parámetros de la URL: `tipo=factura|nota-credito`, `id`, `formato=pdf|zip`. */
export const downloadParamsSchema = z.object({
  tipo: z.enum(["factura", "nota-credito"]).transform((t): DocumentKind => (t === "factura" ? "invoice" : "credit_note")),
  id: z.uuid(),
  formato: z.enum(DOWNLOAD_FORMATS),
});
export type DownloadParams = z.infer<typeof downloadParamsSchema>;

/** Documento inexistente, ajeno o aún no aceptado: 404 sin decir cuál de las tres. */
export class DocumentNotFoundError extends UserError {
  constructor() {
    super("El documento no existe o no está disponible.");
    this.name = "DocumentNotFoundError";
  }
}

export type DownloadedFile = { name: string; contentType: string; content: Buffer };

type Owner = { projectId: string; lotId: string; residentId: string; dianStatus: string };

async function ownerOf(db: Db, projectId: string, kind: DocumentKind, id: string): Promise<Owner | undefined> {
  if (kind === "invoice") {
    const [row] = await db
      .select({ projectId: invoices.projectId, lotId: invoices.lotId, residentId: invoices.residentId, dianStatus: invoices.dianStatus })
      .from(invoices)
      .where(and(eq(invoices.projectId, projectId), eq(invoices.id, id)));
    return row;
  }
  const [row] = await db
    .select({ projectId: creditNotes.projectId, lotId: creditNotes.lotId, residentId: invoices.residentId, dianStatus: creditNotes.dianStatus })
    .from(creditNotes)
    .innerJoin(invoices, and(eq(invoices.projectId, creditNotes.projectId), eq(invoices.id, creditNotes.invoiceId)))
    .where(and(eq(creditNotes.projectId, projectId), eq(creditNotes.id, id)));
  return row;
}

export type DownloadActor = { kind: "resident"; session: ResidentSession } | { kind: "staff"; session: ProjectSession };

export async function downloadDocument(
  db: Db,
  actor: DownloadActor,
  input: unknown,
  /** Solo pruebas: configuración DIAN para generar el AttachedDocument si falta. */
  options: AttachedDocumentOptions = {},
): Promise<DownloadedFile> {
  if (actor.kind === "resident") assertRole(actor.session, ["residente"]);
  else assertRole(actor.session, STAFF_ROLES);
  const params = downloadParamsSchema.parse(input);
  const projectId = actor.session.projectId;

  const owner = await ownerOf(db, projectId, params.tipo, params.id);
  const visible =
    owner !== undefined &&
    owner.dianStatus === "accepted" &&
    (actor.kind === "staff" || (owner.lotId === actor.session.lotId && owner.residentId === actor.session.residentId));
  if (!visible) throw new DocumentNotFoundError();

  const ref = { kind: params.tipo, id: params.id };
  if (params.formato === "zip") {
    // Si el paso de Inngest aún no lo generó, se genera ahora (una sola vez).
    await ensureAttachedDocument(db, systemInvoicingActor(projectId), ref, options);
  }
  const files = await customerFiles(db, projectId, ref, { withZip: params.formato === "zip" });
  const file =
    params.formato === "pdf"
      ? { name: files.pdf.name, contentType: "application/pdf", content: files.pdf.content }
      : { name: files.zip.name, contentType: "application/zip", content: files.zip.content };

  const auditActor = actor.kind === "resident" ? { role: "residente" as const, residentId: actor.session.residentId } : actor.session;
  await recordAudit(db, auditActor, {
    projectId,
    action: params.tipo === "invoice" ? "invoice.downloaded" : "credit_note.downloaded",
    entityType: params.tipo,
    entityId: params.id,
    after: { format: params.formato, fileName: file.name, by: actor.kind === "resident" ? "residente" : actor.session.role },
  });
  return file;
}

export type ResidentDocumentRow = {
  kind: DocumentKind;
  id: string;
  number: string;
  issueDate: string;
  total: number;
  /** Factura a la que corresponde una nota crédito. */
  invoiceNumber: string | null;
};

/** Facturas y notas crédito aceptadas del residente en el lote de su sesión, de la más reciente a la más antigua. */
export async function listResidentDocuments(db: Db, session: ResidentSession): Promise<ResidentDocumentRow[]> {
  assertRole(session, ["residente"]);
  const scope = and(
    eq(invoices.projectId, session.projectId),
    eq(invoices.lotId, session.lotId),
    eq(invoices.residentId, session.residentId),
  );
  const [invoiceRows, noteRows] = await Promise.all([
    db
      .select({ id: invoices.id, prefix: invoices.prefix, number: invoices.number, issueDate: invoices.issueDate, total: invoices.total })
      .from(invoices)
      .where(and(scope, eq(invoices.dianStatus, "accepted")))
      .orderBy(desc(invoices.issuedAt))
      .limit(200),
    db
      .select({
        id: creditNotes.id,
        prefix: creditNotes.prefix,
        number: creditNotes.number,
        issueDate: creditNotes.issueDate,
        total: creditNotes.total,
        invoiceNumber: sql<string>`concat(${invoices.prefix}, ${invoices.number})`,
      })
      .from(creditNotes)
      .innerJoin(invoices, and(eq(invoices.projectId, creditNotes.projectId), eq(invoices.id, creditNotes.invoiceId)))
      .where(and(scope, eq(creditNotes.dianStatus, "accepted")))
      .orderBy(desc(creditNotes.issuedAt))
      .limit(200),
  ]);
  const rows: ResidentDocumentRow[] = [
    ...invoiceRows.map((r) => ({ kind: "invoice" as const, id: r.id, number: `${r.prefix}${r.number}`, issueDate: r.issueDate ?? "", total: r.total, invoiceNumber: null })),
    ...noteRows.map((r) => ({
      kind: "credit_note" as const,
      id: r.id,
      number: `${r.prefix}${r.number}`,
      issueDate: r.issueDate ?? "",
      total: r.total,
      invoiceNumber: r.invoiceNumber,
    })),
  ];
  return rows.sort((a, b) => b.issueDate.localeCompare(a.issueDate) || b.number.localeCompare(a.number));
}

/** URL de descarga (sin datos personales: tipo, id y formato). */
export function downloadHref(base: "/portal/facturas/descargar" | "/admin/pagos/facturas/descargar", kind: DocumentKind, id: string, format: DownloadFormat): string {
  const tipo = kind === "invoice" ? "factura" : "nota-credito";
  return `${base}?${new URLSearchParams({ tipo, id, formato: format }).toString()}`;
}
