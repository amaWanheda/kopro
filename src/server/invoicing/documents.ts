import "server-only";

import { createHash } from "node:crypto";

import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { brand } from "@/config/brand";
import { parseInvoiceIssuer } from "@/config/fiscal";
import {
  creditNoteDocuments,
  creditNotes,
  documentDeliveries,
  invoiceDocuments,
  invoiceNumberingRanges,
  invoices,
  lots,
} from "@/db/schema";
import { bogotaYear, toBogotaDay } from "@/lib/dates";
import { splitNit } from "@/lib/nit";

import { lotLabel } from "../auth/resident-sessions";
import type { Db } from "../auth/types";
import { insertUnlessDuplicate, safeErrorDetail } from "../errors";
import { inTransaction } from "../transaction";

import { type InvoicingActor, recordInvoicingAudit } from "./actor";
import type { DianConfig } from "./dian-env";
import { dianFileNames, nextDianFileSequence } from "./dian/file-names";
import { zipFiles } from "./dian/zip";
import type { InvoiceDelivery } from "./delivery";
import { InvoicingError } from "./errors";
import { renderDocumentPdf } from "./pdf/render-pdf";
import { signingCredentials } from "./signing";
import { renderAttachedDocument } from "./ubl/attached-document";
import { bogotaIssueTime } from "./ubl/build";
import { readSignedDocument } from "./ubl/read-document";
import { signUblXml } from "./ubl/xades";

/**
 * Documentos para el adquiriente de una factura o nota crédito aceptada: el
 * AttachedDocument (anexo 6.4), su representación gráfica (PDF) y el ZIP con
 * los dos (anexo 9.1), más su entrega (`document_deliveries`).
 */

export type DocumentKind = "invoice" | "credit_note";
export type DocumentRef = { kind: DocumentKind; id: string };

/** Tamaño máximo del ZIP para el adquiriente (anexo 9.1: 2 MB). */
export const CUSTOMER_PACKAGE_MAX_BYTES = 2 * 1024 * 1024;

const documentRefSchema = z.object({ kind: z.enum(["invoice", "credit_note"]), id: z.uuid() });

type DocumentState = {
  projectId: string;
  lotId: string;
  /** Adquiriente: el residente de la factura (la nota crédito, el de su factura). */
  residentId: string;
  label: string;
  dianStatus: string;
};

const NOUN: Record<DocumentKind, string> = { invoice: "Factura", credit_note: "Nota crédito" };

async function documentState(db: Db, projectId: string, ref: DocumentRef, lock = false): Promise<DocumentState | undefined> {
  if (ref.kind === "invoice") {
    const query = db
      .select({
        projectId: invoices.projectId,
        lotId: invoices.lotId,
        residentId: invoices.residentId,
        prefix: invoices.prefix,
        number: invoices.number,
        dianStatus: invoices.dianStatus,
      })
      .from(invoices)
      .where(and(eq(invoices.projectId, projectId), eq(invoices.id, ref.id)));
    const [row] = lock ? await query.for("update") : await query;
    return row && { ...row, label: `${row.prefix}${row.number}` };
  }
  // Solo se bloquea la nota crédito, no su factura.
  if (lock) {
    await db
      .select({ id: creditNotes.id })
      .from(creditNotes)
      .where(and(eq(creditNotes.projectId, projectId), eq(creditNotes.id, ref.id)))
      .for("update");
  }
  const [row] = await db
    .select({
      projectId: creditNotes.projectId,
      lotId: creditNotes.lotId,
      residentId: invoices.residentId,
      prefix: creditNotes.prefix,
      number: creditNotes.number,
      dianStatus: creditNotes.dianStatus,
    })
    .from(creditNotes)
    .innerJoin(invoices, and(eq(invoices.projectId, creditNotes.projectId), eq(invoices.id, creditNotes.invoiceId)))
    .where(and(eq(creditNotes.projectId, projectId), eq(creditNotes.id, ref.id)));
  return row && { ...row, label: `${row.prefix}${row.number}` };
}

type StoredDocument = { id: string; content: string; fileName: string | null };

async function storedDocument(
  db: Db,
  ref: DocumentRef,
  kind: "signed_xml" | "application_response" | "attached_document",
): Promise<StoredDocument | undefined> {
  if (ref.kind === "invoice") {
    const [row] = await db
      .select({ id: invoiceDocuments.id, content: invoiceDocuments.content, fileName: invoiceDocuments.fileName })
      .from(invoiceDocuments)
      .where(and(eq(invoiceDocuments.invoiceId, ref.id), eq(invoiceDocuments.kind, kind)))
      // Si la DIAN respondió más de una vez, vale la última respuesta.
      .orderBy(desc(invoiceDocuments.createdAt))
      .limit(1);
    return row;
  }
  const [row] = await db
    .select({ id: creditNoteDocuments.id, content: creditNoteDocuments.content, fileName: creditNoteDocuments.fileName })
    .from(creditNoteDocuments)
    .where(and(eq(creditNoteDocuments.creditNoteId, ref.id), eq(creditNoteDocuments.kind, kind)))
    .orderBy(desc(creditNoteDocuments.createdAt))
    .limit(1);
  return row;
}

export type AttachedDocumentResult = { documentId: string; fileName: string; created: boolean };

export type AttachedDocumentOptions = {
  /** Configuración DIAN con el certificado; por defecto, la de las variables de entorno. */
  config?: DianConfig;
  issuer?: unknown;
  now?: Date;
};

/**
 * Genera, firma y guarda el AttachedDocument de una factura o nota crédito
 * aceptada (uno solo por documento: si ya existe, lo devuelve sin tocar nada).
 * La fila del documento se bloquea durante la generación, así que dos llamadas a
 * la vez no lo duplican. Su nombre sigue el anexo 6.5.7 (`ad` + NIT + 000 + año +
 * consecutivo propio de los contenedores).
 */
export async function ensureAttachedDocument(
  db: Db,
  actor: InvoicingActor,
  input: unknown,
  options: AttachedDocumentOptions = {},
): Promise<AttachedDocumentResult> {
  const ref = documentRefSchema.parse(input);
  const { projectId } = actor;
  return inTransaction(db, async (tx) => {
    const state = await documentState(tx, projectId, ref, true);
    if (!state) throw new InvoicingError("inconsistent_data", `${NOUN[ref.kind]} no existe en este proyecto.`);
    const existing = await storedDocument(tx, ref, "attached_document");
    if (existing?.fileName) return { documentId: existing.id, fileName: existing.fileName, created: false };
    if (state.dianStatus !== "accepted") {
      throw new InvoicingError("inconsistent_data", `${NOUN[ref.kind]} ${state.label} aún no está aceptada por la DIAN.`);
    }
    const signed = await storedDocument(tx, ref, "signed_xml");
    const response = await storedDocument(tx, ref, "application_response");
    if (!signed || !response) {
      throw new InvoicingError("inconsistent_data", `Falta el XML firmado o la respuesta de la DIAN de ${state.label}.`);
    }
    const issuer = options.issuer === undefined ? parseInvoiceIssuer() : parseInvoiceIssuer(options.issuer);
    if (!issuer.ok) throw new InvoicingError("issuer_incomplete", `Datos fiscales del emisor incompletos: ${issuer.problems.join(" ")}`);
    const { config, credentials } = signingCredentials(options.config);

    const now = options.now ?? new Date();
    const nit = splitNit(issuer.issuer.nit).number;
    const year = bogotaYear(now);
    const sequence = await nextDianFileSequence(tx, nit, year, "ad");
    const names = dianFileNames(nit, year, sequence, "ad");
    const attached = renderAttachedDocument({
      ambient: config.ambientCode,
      id: String(sequence),
      issueDate: toBogotaDay(now),
      issueTime: bogotaIssueTime(now),
      documentXml: signed.content,
      applicationResponseXml: response.content,
    });
    const content = signUblXml(attached.xml, credentials, now, 0);
    const sha256 = createHash("sha256").update(content, "utf8").digest("hex");
    const documentId = crypto.randomUUID();
    const row = { id: documentId, projectId, kind: "attached_document" as const, content, sha256, fileName: names.xml };
    if (ref.kind === "invoice") await tx.insert(invoiceDocuments).values({ ...row, invoiceId: ref.id });
    else await tx.insert(creditNoteDocuments).values({ ...row, creditNoteId: ref.id });
    await recordInvoicingAudit(tx, actor, {
      projectId,
      action: ref.kind === "invoice" ? "invoice.attached_document_created" : "credit_note.attached_document_created",
      entityType: ref.kind,
      entityId: ref.id,
      after: { attachedDocument: { documentId, fileName: names.xml, sha256 } },
    });
    return { documentId, fileName: names.xml, created: true };
  });
}

/**
 * Deja la entrega del documento en `pending_delivery` (una por documento;
 * repetirlo no hace nada). Requiere el AttachedDocument.
 */
export async function prepareDelivery(db: Db, actor: InvoicingActor, input: unknown): Promise<{ deliveryId: string; created: boolean }> {
  const ref = documentRefSchema.parse(input);
  const { projectId } = actor;
  return inTransaction(db, async (tx) => {
    const state = await documentState(tx, projectId, ref);
    if (!state) throw new InvoicingError("inconsistent_data", `${NOUN[ref.kind]} no existe en este proyecto.`);
    if (!(await storedDocument(tx, ref, "attached_document"))) {
      throw new InvoicingError("inconsistent_data", `${state.label} no tiene AttachedDocument.`);
    }
    const deliveryId = crypto.randomUUID();
    const created = await insertUnlessDuplicate(
      ref.kind === "invoice" ? "document_deliveries_invoice_unique" : "document_deliveries_credit_note_unique",
      () =>
        tx.insert(documentDeliveries).values({
          id: deliveryId,
          projectId,
          lotId: state.lotId,
          documentKind: ref.kind,
          invoiceId: ref.kind === "invoice" ? ref.id : null,
          creditNoteId: ref.kind === "credit_note" ? ref.id : null,
        }),
    );
    if (!created) {
      const [row] = await tx
        .select({ id: documentDeliveries.id })
        .from(documentDeliveries)
        .where(ref.kind === "invoice" ? eq(documentDeliveries.invoiceId, ref.id) : eq(documentDeliveries.creditNoteId, ref.id));
      if (!row) throw new Error("La entrega existente no se encontró.");
      return { deliveryId: row.id, created: false };
    }
    await recordInvoicingAudit(tx, actor, {
      projectId,
      action: "document_delivery.created",
      entityType: "document_delivery",
      entityId: deliveryId,
      after: { documentKind: ref.kind, documentId: ref.id, status: "pending_delivery" },
    });
    return { deliveryId, created: true };
  });
}

export type CustomerFiles = {
  label: string;
  pdf: { name: string; content: Buffer };
  zip: { name: string; content: Buffer };
};

/**
 * PDF y ZIP del adquiriente. El PDF se genera cada vez a partir del XML firmado
 * (no se guarda: es una imagen del XML). Nombres: los del AttachedDocument
 * (`ad….xml`, `ad….pdf`) y `z….zip`; el anexo 9.1 no los reglamenta para la
 * entrega al adquiriente y usa los del 6.5.7.
 */
export async function customerFiles(db: Db, projectId: string, input: unknown, options: { withZip?: boolean } = {}): Promise<CustomerFiles> {
  const ref = documentRefSchema.parse(input);
  const state = await documentState(db, projectId, ref);
  if (!state) throw new InvoicingError("inconsistent_data", `${NOUN[ref.kind]} no existe en este proyecto.`);
  if (state.dianStatus !== "accepted") {
    throw new InvoicingError("inconsistent_data", `${NOUN[ref.kind]} ${state.label} aún no está aceptada por la DIAN.`);
  }
  const signed = await storedDocument(db, ref, "signed_xml");
  if (!signed) throw new InvoicingError("inconsistent_data", `Falta el XML firmado de ${state.label}.`);
  const view = readSignedDocument(signed.content);

  const [lot] = await db
    .select({ blockNumber: lots.blockNumber, lotNumber: lots.lotNumber })
    .from(lots)
    .where(and(eq(lots.projectId, projectId), eq(lots.id, state.lotId)));
  let resolutionDate: string | null = null;
  let reason: string | null = null;
  if (ref.kind === "invoice") {
    const [range] = await db
      .select({ date: invoiceNumberingRanges.resolutionDate })
      .from(invoices)
      .innerJoin(
        invoiceNumberingRanges,
        and(eq(invoiceNumberingRanges.projectId, invoices.projectId), eq(invoiceNumberingRanges.id, invoices.numberingRangeId)),
      )
      .where(and(eq(invoices.projectId, projectId), eq(invoices.id, ref.id)));
    resolutionDate = range?.date ?? null;
  } else {
    const [note] = await db
      .select({ note: creditNotes.note })
      .from(creditNotes)
      .where(and(eq(creditNotes.projectId, projectId), eq(creditNotes.id, ref.id)));
    reason = note?.note ?? null;
  }
  const pdf = await renderDocumentPdf(
    view,
    { resolutionDate, reason, lotLabel: lot ? lotLabel(lot.blockNumber, lot.lotNumber) : null, test: view.ambient === "2" },
    brand,
  );

  const attached = await storedDocument(db, ref, "attached_document");
  const stem = attached?.fileName?.replace(/^ad/, "").replace(/\.xml$/, "");
  const pdfName = stem ? `ad${stem}.pdf` : `${state.label}.pdf`;
  if (options.withZip === false) return { label: state.label, pdf: { name: pdfName, content: pdf }, zip: { name: "", content: Buffer.alloc(0) } };
  if (!attached?.fileName || !stem) throw new InvoicingError("inconsistent_data", `${state.label} aún no tiene AttachedDocument.`);
  const zip = zipFiles(
    [
      { name: attached.fileName, content: Buffer.from(attached.content, "utf8") },
      { name: pdfName, content: pdf },
    ],
    new Date(),
  );
  if (zip.length > CUSTOMER_PACKAGE_MAX_BYTES) {
    throw new InvoicingError("inconsistent_data", `El paquete de ${state.label} supera los 2 MB del anexo.`);
  }
  return { label: state.label, pdf: { name: pdfName, content: pdf }, zip: { name: `z${stem}.zip`, content: zip } };
}

export type DeliveryOutcome = "delivered" | "already_delivered" | "no_provider";

/**
 * Entrega el ZIP con el proveedor del entorno. Sin proveedor, la entrega se
 * queda pendiente. Si el proveedor falla, se suman los intentos, se guarda el
 * motivo (sin datos personales) y se lanza el error para que Inngest reintente.
 */
export async function deliverDocument(
  db: Db,
  actor: InvoicingActor,
  input: unknown,
  delivery: InvoiceDelivery | null,
  now: () => Date = () => new Date(),
): Promise<DeliveryOutcome> {
  const ref = documentRefSchema.parse(input);
  const { projectId } = actor;
  const column = ref.kind === "invoice" ? documentDeliveries.invoiceId : documentDeliveries.creditNoteId;
  const [row] = await db
    .select({ id: documentDeliveries.id, status: documentDeliveries.status })
    .from(documentDeliveries)
    .where(and(eq(documentDeliveries.projectId, projectId), eq(column, ref.id)));
  if (!row) throw new InvoicingError("inconsistent_data", "El documento no tiene entrega pendiente.");
  if (row.status === "delivered") return "already_delivered";
  if (!delivery) return "no_provider";

  const files = await customerFiles(db, projectId, ref);
  try {
    await delivery.deliver({
      projectId,
      documentLabel: `${ref.kind === "invoice" ? "Factura electrónica" : "Nota crédito electrónica"} ${files.label}`,
      zipName: files.zip.name,
      zip: files.zip.content,
    });
  } catch (error) {
    const at = now();
    await db
      .update(documentDeliveries)
      .set({
        attempts: sql`${documentDeliveries.attempts} + 1`,
        lastAttemptAt: at,
        lastError: `${delivery.channel}: ${safeErrorDetail(error)}`.slice(0, 1000),
      })
      .where(and(eq(documentDeliveries.id, row.id), eq(documentDeliveries.status, "pending_delivery")));
    throw error;
  }
  return inTransaction(db, async (tx) => {
    const at = now();
    const [current] = await tx
      .select({ status: documentDeliveries.status })
      .from(documentDeliveries)
      .where(eq(documentDeliveries.id, row.id))
      .for("update");
    if (current?.status === "delivered") return "already_delivered";
    await tx
      .update(documentDeliveries)
      .set({
        status: "delivered",
        channel: delivery.channel,
        attempts: sql`${documentDeliveries.attempts} + 1`,
        lastAttemptAt: at,
        deliveredAt: at,
      })
      .where(eq(documentDeliveries.id, row.id));
    await recordInvoicingAudit(tx, actor, {
      projectId,
      action: "document_delivery.delivered",
      entityType: "document_delivery",
      entityId: row.id,
      before: { status: "pending_delivery" },
      after: { status: "delivered", channel: delivery.channel, zip: files.zip.name },
    });
    return "delivered";
  });
}
