import "server-only";

import { and, asc, desc, eq, ne } from "drizzle-orm";
import { z } from "zod";

import { hasRole, STAFF_ROLES, WRITE_ROLES } from "@/config/roles";
import {
  adjustments,
  type CREDIT_NOTE_CORRECTION_CODES,
  type CREDIT_NOTE_ORIGINS,
  type CREDIT_NOTE_REQUEST_STATUSES,
  creditNoteRequests,
  creditNotes,
  type DIAN_STATUSES,
  invoices,
  lots,
  paymentIntents,
  payments,
  residents,
} from "@/db/schema";

import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { assertRole } from "../session";

import {
  APPLICATION_INVOICE_WITHOUT_CREDIT_NOTE,
  type CreditableLine,
  creditableLines,
  RESERVATION_INVOICE_WITHOUT_REBATE,
} from "./credit-notes";

type DianStatus = (typeof DIAN_STATUSES)[number];

export type InvoiceDetailLine = CreditableLine & {
  /** Lo máximo que se puede rebajar hoy desde el panel (0 en el anticipo y en la reserva: se acreditan con su devolución). */
  maxCreditable: number;
};

export type InvoiceCreditNote = {
  id: string;
  prefix: string;
  number: number;
  origin: (typeof CREDIT_NOTE_ORIGINS)[number];
  correctionCode: (typeof CREDIT_NOTE_CORRECTION_CODES)[number];
  note: string;
  total: number;
  dianStatus: DianStatus;
  issueDate: string | null;
  createdAt: Date;
};

export type InvoiceCreditNoteRequest = {
  id: string;
  origin: (typeof CREDIT_NOTE_ORIGINS)[number];
  status: (typeof CREDIT_NOTE_REQUEST_STATUSES)[number];
  lastError: string | null;
  createdAt: Date;
};

export type InvoiceDetail = {
  id: string;
  /** El pago facturado; null en la factura de una aplicación de saldo a favor. */
  paymentId: string | null;
  paymentReference: string | null;
  /** La aplicación de saldo a favor de rebaja facturada; null en la de un pago. */
  creditApplicationId: string | null;
  lotId: string;
  blockNumber: string;
  lotNumber: string;
  residentName: string;
  prefix: string;
  number: number;
  issueDate: string | null;
  dianStatus: DianStatus;
  cufe: string | null;
  subtotal: number;
  vat: number;
  total: number;
  lines: InvoiceDetailLine[];
  creditNotes: InvoiceCreditNote[];
  /** Solicitudes de nota crédito de esta factura (o de su pago) que aún no tienen nota. */
  pendingRequests: InvoiceCreditNoteRequest[];
  /** Null: la sesión puede emitir una nota crédito. Si no, el motivo. */
  creditNoteBlocked: string | null;
};

/**
 * Detalle de una factura del proyecto de la sesión (todos los roles lo ven):
 * sus líneas con lo acreditado, lo reservado y lo que aún se puede rebajar, y
 * sus notas crédito. Solo superadmin y admin pueden emitir una nota, y solo
 * sobre una factura aceptada por la DIAN cuyo pago no se haya revertido.
 */
export async function getInvoiceDetail(db: Db, session: ProjectSession, invoiceId: unknown): Promise<InvoiceDetail | null> {
  assertRole(session, STAFF_ROLES);
  const parsed = z.uuid().safeParse(invoiceId);
  if (!parsed.success) return null;
  const { projectId } = session;

  const [invoice] = await db
    .select({
      id: invoices.id,
      paymentId: invoices.paymentId,
      paymentReference: paymentIntents.reference,
      creditApplicationId: invoices.creditApplicationId,
      lotId: invoices.lotId,
      blockNumber: lots.blockNumber,
      lotNumber: lots.lotNumber,
      residentName: residents.fullName,
      prefix: invoices.prefix,
      number: invoices.number,
      issueDate: invoices.issueDate,
      dianStatus: invoices.dianStatus,
      cufe: invoices.cufe,
      subtotal: invoices.subtotal,
      vat: invoices.vat,
      total: invoices.total,
    })
    .from(invoices)
    .leftJoin(payments, and(eq(payments.projectId, invoices.projectId), eq(payments.id, invoices.paymentId)))
    .leftJoin(paymentIntents, and(eq(paymentIntents.projectId, payments.projectId), eq(paymentIntents.id, payments.intentId)))
    .innerJoin(lots, and(eq(lots.projectId, invoices.projectId), eq(lots.id, invoices.lotId)))
    .innerJoin(residents, and(eq(residents.projectId, invoices.projectId), eq(residents.id, invoices.residentId)))
    .where(and(eq(invoices.projectId, projectId), eq(invoices.id, parsed.data)));
  if (!invoice) return null;
  // La factura de una aplicación de saldo a favor no tiene pago: ni solicitudes por pago ni reversión.
  const paymentId = invoice.paymentId ?? "";

  const [lines, notes, requests, reversal] = await Promise.all([
    creditableLines(db, projectId, [invoice.id]),
    db
      .select({
        id: creditNotes.id,
        prefix: creditNotes.prefix,
        number: creditNotes.number,
        origin: creditNotes.origin,
        correctionCode: creditNotes.correctionCode,
        note: creditNotes.note,
        total: creditNotes.total,
        dianStatus: creditNotes.dianStatus,
        issueDate: creditNotes.issueDate,
        createdAt: creditNotes.createdAt,
      })
      .from(creditNotes)
      .where(and(eq(creditNotes.projectId, projectId), eq(creditNotes.invoiceId, invoice.id)))
      .orderBy(asc(creditNotes.number)),
    db
      .select({
        id: creditNoteRequests.id,
        origin: creditNoteRequests.origin,
        status: creditNoteRequests.status,
        lastError: creditNoteRequests.lastError,
        createdAt: creditNoteRequests.createdAt,
      })
      .from(creditNoteRequests)
      .where(
        and(
          eq(creditNoteRequests.projectId, projectId),
          eq(creditNoteRequests.status, "pending"),
          // Las de su pago (sin las anulaciones de facturas de aplicación) o, en una factura de
          // aplicación, la anulación de esa aplicación.
          invoice.creditApplicationId
            ? eq(creditNoteRequests.creditApplicationId, invoice.creditApplicationId)
            : and(eq(creditNoteRequests.paymentId, paymentId), ne(creditNoteRequests.origin, "application_reversal")),
        ),
      )
      .orderBy(desc(creditNoteRequests.createdAt)),
    db
      .select({ id: adjustments.id })
      .from(adjustments)
      .where(and(eq(adjustments.projectId, projectId), eq(adjustments.paymentId, paymentId), eq(adjustments.kind, "payment_reversal"))),
  ]);

  const creditNoteBlocked = !hasRole(session.role, WRITE_ROLES)
    ? "Solo la administración puede emitir notas crédito."
    : invoice.paymentId === null
      ? APPLICATION_INVOICE_WITHOUT_CREDIT_NOTE
      : lines.some((l) => l.concept === "reservation")
        ? RESERVATION_INVOICE_WITHOUT_REBATE
        : invoice.dianStatus !== "accepted"
      ? "La nota crédito solo se emite sobre una factura aceptada por la DIAN."
      : reversal.length > 0
        ? "El pago de esta factura fue anulado por la pasarela: su nota crédito por el total ya está en curso."
        : lines.every((l) => l.concept === "advance_payment" || l.remaining <= 0)
          ? "No queda nada por acreditar en esta factura."
          : null;

  return {
    ...invoice,
    lines: lines.map((l) => ({
      ...l,
      maxCreditable: l.concept === "advance_payment" || l.concept === "reservation" ? 0 : Math.max(0, l.remaining),
    })),
    creditNotes: notes,
    pendingRequests: requests,
    creditNoteBlocked,
  };
}

/** Factura de un pago del proyecto de la sesión, para enlazarla desde el detalle del pago. */
export async function findPaymentInvoice(
  db: Db,
  session: ProjectSession,
  paymentId: string,
): Promise<{ id: string; prefix: string; number: number; dianStatus: DianStatus } | null> {
  assertRole(session, STAFF_ROLES);
  const [row] = await db
    .select({ id: invoices.id, prefix: invoices.prefix, number: invoices.number, dianStatus: invoices.dianStatus })
    .from(invoices)
    .where(and(eq(invoices.projectId, session.projectId), eq(invoices.paymentId, paymentId)));
  return row ?? null;
}
