import "server-only";

import { and, asc, eq, inArray, is, ne, sql } from "drizzle-orm";
import { MySqlTransaction } from "drizzle-orm/mysql-core";
import { z } from "zod";

import { WRITE_ROLES } from "@/config/roles";
import { type InvoiceIssuer, parseInvoiceIssuer } from "@/config/fiscal";
import {
  adjustments,
  type CREDIT_NOTE_ORIGINS,
  creditNoteLines,
  creditNoteNumbering,
  creditNoteRequestLines,
  creditNoteRequests,
  creditNotes,
  type DIAN_STATUSES,
  type INVOICE_LINE_CONCEPTS,
  invoiceLines,
  invoiceRequests,
  invoices,
  lotCreditApplications,
  lotCreditMovements,
  lotCredits,
  lots,
  paymentAlerts,
} from "@/db/schema";
import { formatCOP } from "@/lib/money";
import { type ManualCreditNoteInput, manualCreditNoteSchema } from "@/lib/validation/credit-notes";

import { recordAudit, recordSystemAudit } from "../audit";
import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { toSafeInteger } from "../db-values";
import { insertUnlessDuplicate, safeErrorDetail, UserError } from "../errors";
import { movementNotCancelled } from "../payments/lot-fees";
import { assertRole } from "../session";
import { inTransaction } from "../transaction";

import { alertInvoiceFailure } from "./alerts";
import { InvoicingError } from "./errors";
import { splitVat } from "./tax";
import type { CorrectionCode } from "./ubl/codes";

/**
 * Notas crédito electrónicas (Fase 3), en dos pasos como la factura:
 * 1. El origen deja una solicitud (`credit_note_requests`) en su propia
 *    transacción, idempotente por origen: la reversión de un pago
 *    (`enqueueReversalCreditNote`), la devolución de un saldo a favor
 *    (`enqueueRefundCreditNote`) o la rebaja del panel (`issueManualCreditNote`,
 *    que además registra el ajuste y el saldo a favor). Nada de esto impide ni
 *    deshace pagos, devoluciones ni ajustes.
 * 2. `processCreditNoteRequest`, en otra transacción, crea la nota (borrador)
 *    sobre una factura ACEPTADA por la DIAN; si aún no lo está, la solicitud
 *    espera. Firmar y enviar son pasos aparte.
 *
 * Lo acreditado de una línea nunca supera su total: se comprueba con la factura
 * bloqueada (`select … for update`), contando las notas ya creadas y lo
 * reservado por rebajas pendientes. Todo lleva el IVA incluido (`splitVat`).
 */

type DianStatus = (typeof DIAN_STATUSES)[number];
type LineConcept = (typeof INVOICE_LINE_CONCEPTS)[number];
type Origin = (typeof CREDIT_NOTE_ORIGINS)[number];

/** Texto de la nota (`cbc:Note`) de una reversión de pago. */
export const REVERSAL_NOTE = "Reversión del pago facturado: la pasarela de pagos anuló la transacción.";
/** Texto de la nota que anula la factura de una aplicación de saldo a favor de rebaja. */
export const APPLICATION_REVERSAL_NOTE =
  "Anulación de la factura de aplicación de saldo a favor: se revirtió el pago cuya rebaja originó ese saldo a favor.";
/** Texto de la nota de la devolución del pago de una reserva. */
export const RESERVATION_REFUND_NOTE = "Devolución al residente del pago de una reserva de zona común.";
/** Texto de la nota de una devolución de saldo a favor. */
export const REFUND_NOTE = "Devolución al residente de saldo a favor facturado como anticipo.";

/**
 * Las facturas de una aplicación de saldo a favor de rebaja no tienen pago: la
 * rebaja desde el panel registra su ajuste sobre un pago, así que por ahora no
 * se emite nota crédito sobre ellas.
 */
export const APPLICATION_INVOICE_WITHOUT_CREDIT_NOTE =
  "Esta factura es de una aplicación de saldo a favor: por ahora no admite notas crédito desde el panel.";

/** La factura del pago de una reserva no admite rebajas: se acredita entera al registrar su devolución. */
export const RESERVATION_INVOICE_WITHOUT_REBATE =
  "Esta factura es del pago de una reserva: no admite rebajas. Se acredita completa al registrar la devolución en Reservas.";

/** Motivo de la espera mientras la factura no está aceptada (sin datos personales). */
const WAITING_FOR_INVOICE = "En espera: la factura aún no está aceptada por la DIAN.";

/* ------------------------------------------------------------------ */
/* 1. Solicitudes                                                      */
/* ------------------------------------------------------------------ */

async function requestIdBy(tx: Db, column: "adjustmentId" | "refundMovementId", value: string): Promise<string> {
  const [row] = await tx
    .select({ id: creditNoteRequests.id })
    .from(creditNoteRequests)
    .where(eq(creditNoteRequests[column], value));
  if (!row) throw new Error("No se pudo registrar la solicitud de nota crédito.");
  return row.id;
}

/**
 * Dentro de la transacción de la reversión del pago: solicitud de la nota por lo
 * que quede sin acreditar de su factura. Idempotente por ajuste de reversión.
 */
export async function enqueueReversalCreditNote(
  tx: Db,
  reversal: { projectId: string; lotId: string; paymentId: string; adjustmentId: string },
): Promise<string> {
  await tx
    .insert(creditNoteRequests)
    .values({ id: crypto.randomUUID(), ...reversal, origin: "payment_reversal" })
    .onDuplicateKeyUpdate({ set: { adjustmentId: sql`${creditNoteRequests.adjustmentId}` } });
  const id = await requestIdBy(tx, "adjustmentId", reversal.adjustmentId);
  await recordSystemAudit(tx, {
    projectId: reversal.projectId,
    action: "credit_note.requested",
    entityType: "credit_note_request",
    entityId: id,
    after: { origin: "payment_reversal", lotId: reversal.lotId, paymentId: reversal.paymentId, adjustmentId: reversal.adjustmentId },
  });
  return id;
}

/**
 * Dentro de la transacción de la reversión del pago: una solicitud por cada
 * aplicación del saldo a favor de sus rebajas que ya pidió su factura (aceptada,
 * en curso o por crear). Cada nota anulará lo que quede sin acreditar de esa
 * factura de aplicación. Idempotente por aplicación
 * (`credit_note_requests_application_unique`). Devuelve los ids de las solicitudes.
 */
export async function enqueueApplicationReversalCreditNotes(
  tx: Db,
  reversal: { projectId: string; lotId: string; paymentId: string },
): Promise<string[]> {
  const { projectId, lotId, paymentId } = reversal;
  const applications = await tx
    .select({ movementId: lotCreditMovements.id })
    .from(lotCreditMovements)
    .innerJoin(lotCredits, and(eq(lotCredits.projectId, lotCreditMovements.projectId), eq(lotCredits.id, lotCreditMovements.lotCreditId)))
    .innerJoin(adjustments, and(eq(adjustments.projectId, lotCredits.projectId), eq(adjustments.id, lotCredits.adjustmentId)))
    .innerJoin(
      invoiceRequests,
      and(eq(invoiceRequests.projectId, lotCreditMovements.projectId), eq(invoiceRequests.creditApplicationId, lotCreditMovements.id)),
    )
    .where(
      and(
        eq(lotCreditMovements.projectId, projectId),
        eq(lotCreditMovements.lotId, lotId),
        eq(lotCreditMovements.kind, "application"),
        eq(adjustments.kind, "credit_note"),
        eq(adjustments.paymentId, paymentId),
      ),
    )
    .orderBy(asc(lotCreditMovements.createdAt), asc(lotCreditMovements.id));

  const ids: string[] = [];
  for (const { movementId } of applications) {
    const id = crypto.randomUUID();
    const created = await insertUnlessDuplicate("credit_note_requests_application_unique", () =>
      tx.insert(creditNoteRequests).values({ id, projectId, lotId, origin: "application_reversal", paymentId, creditApplicationId: movementId }),
    );
    if (!created) {
      const [row] = await tx
        .select({ id: creditNoteRequests.id })
        .from(creditNoteRequests)
        .where(eq(creditNoteRequests.creditApplicationId, movementId));
      if (!row) throw new Error("No se pudo registrar la solicitud de nota crédito.");
      ids.push(row.id);
      continue;
    }
    await recordSystemAudit(tx, {
      projectId,
      action: "credit_note.requested",
      entityType: "credit_note_request",
      entityId: id,
      after: { origin: "application_reversal", lotId, paymentId, creditApplicationId: movementId },
    });
    ids.push(id);
  }
  return ids;
}

/**
 * Dentro de la transacción de la devolución: solicitud de la nota por lo
 * devuelto, solo si el saldo a favor salió de un pago (anticipo facturado). El
 * de un ajuste (una rebaja, que ya tiene su nota, o mora recalculada) no se
 * facturó como anticipo: no lleva nota y devuelve null.
 */
export async function enqueueRefundCreditNote(
  tx: Db,
  session: ProjectSession,
  refund: { lotId: string; lotCreditId: string; movementId: string },
): Promise<string | null> {
  const { projectId } = session;
  const [credit] = await tx
    .select({ paymentId: lotCredits.paymentId })
    .from(lotCredits)
    .where(and(eq(lotCredits.projectId, projectId), eq(lotCredits.lotId, refund.lotId), eq(lotCredits.id, refund.lotCreditId)));
  if (!credit?.paymentId) return null;
  const id = crypto.randomUUID();
  await tx.insert(creditNoteRequests).values({
    id,
    projectId,
    lotId: refund.lotId,
    origin: "credit_refund",
    paymentId: credit.paymentId,
    refundMovementId: refund.movementId,
    createdBy: session.authUserId,
  });
  await recordAudit(tx, session, {
    projectId,
    action: "credit_note.requested",
    entityType: "credit_note_request",
    entityId: id,
    after: { origin: "credit_refund", lotId: refund.lotId, lotCreditId: refund.lotCreditId, movementId: refund.movementId },
  });
  return id;
}

/**
 * Dentro de la transacción que registra la devolución del pago de una reserva:
 * solicitud de la nota por todo lo que quede sin acreditar de la factura de ese
 * pago (anulación). Idempotente por devolución (`credit_note_requests_reservation_refund_unique`).
 */
export async function enqueueReservationRefundCreditNote(
  tx: Db,
  session: ProjectSession,
  refund: { lotId: string; paymentId: string; reservationRefundId: string },
): Promise<string> {
  const { projectId } = session;
  await tx
    .insert(creditNoteRequests)
    .values({ id: crypto.randomUUID(), projectId, ...refund, origin: "reservation_refund", createdBy: session.authUserId })
    .onDuplicateKeyUpdate({ set: { reservationRefundId: sql`${creditNoteRequests.reservationRefundId}` } });
  const [row] = await tx
    .select({ id: creditNoteRequests.id })
    .from(creditNoteRequests)
    .where(eq(creditNoteRequests.reservationRefundId, refund.reservationRefundId));
  if (!row) throw new Error("No se pudo registrar la solicitud de nota crédito.");
  await recordAudit(tx, session, {
    projectId,
    action: "credit_note.requested",
    entityType: "credit_note_request",
    entityId: row.id,
    after: { origin: "reservation_refund", lotId: refund.lotId, paymentId: refund.paymentId, reservationRefundId: refund.reservationRefundId },
  });
  return row.id;
}

/** ¿La devolución ya tiene solicitud de nota crédito? Entonces no se puede anular. */
export async function refundHasCreditNote(tx: Db, projectId: string, movementId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: creditNoteRequests.id })
    .from(creditNoteRequests)
    .where(and(eq(creditNoteRequests.projectId, projectId), eq(creditNoteRequests.refundMovementId, movementId)));
  return row !== undefined;
}

/* ------------------------------------------------------------------ */
/* Lo acreditable de cada línea                                        */
/* ------------------------------------------------------------------ */

export type CreditableLine = {
  id: string;
  invoiceId: string;
  /** Null en las líneas de la factura de una aplicación de saldo a favor. */
  paymentId: string | null;
  lineNumber: number;
  concept: LineConcept;
  description: string;
  base: number;
  vat: number;
  total: number;
  vatRatePct: string;
  /** Ya acreditado en notas crédito (creadas, en cualquier estado). */
  credited: { base: number; vat: number; total: number };
  /** Reservado por rebajas del panel aún sin nota. */
  reserved: number;
  /** Lo que aún se puede acreditar: total − acreditado − reservado. */
  remaining: number;
};

/** Líneas de las facturas con lo acreditado y lo reservado (sin la solicitud `exceptRequestId`). */
export async function creditableLines(
  db: Db,
  projectId: string,
  invoiceIds: readonly string[],
  exceptRequestId?: string,
): Promise<CreditableLine[]> {
  if (invoiceIds.length === 0) return [];
  const ids = [...new Set(invoiceIds)];
  const [lines, credited, reserved] = await Promise.all([
    db
      .select({
        id: invoiceLines.id,
        invoiceId: invoiceLines.invoiceId,
        paymentId: invoiceLines.paymentId,
        lineNumber: invoiceLines.lineNumber,
        concept: invoiceLines.concept,
        description: invoiceLines.description,
        base: invoiceLines.base,
        vat: invoiceLines.vat,
        total: invoiceLines.total,
        vatRatePct: invoiceLines.vatRatePct,
      })
      .from(invoiceLines)
      .where(and(eq(invoiceLines.projectId, projectId), inArray(invoiceLines.invoiceId, ids)))
      .orderBy(asc(invoiceLines.invoiceId), asc(invoiceLines.lineNumber)),
    db
      .select({
        lineId: creditNoteLines.invoiceLineId,
        base: sql`sum(${creditNoteLines.base})`.mapWith(toSafeInteger),
        vat: sql`sum(${creditNoteLines.vat})`.mapWith(toSafeInteger),
        total: sql`sum(${creditNoteLines.total})`.mapWith(toSafeInteger),
      })
      .from(creditNoteLines)
      .where(and(eq(creditNoteLines.projectId, projectId), inArray(creditNoteLines.invoiceId, ids)))
      .groupBy(creditNoteLines.invoiceLineId),
    db
      .select({
        lineId: creditNoteRequestLines.invoiceLineId,
        amount: sql`sum(${creditNoteRequestLines.amount})`.mapWith(toSafeInteger),
      })
      .from(creditNoteRequestLines)
      .innerJoin(
        creditNoteRequests,
        and(eq(creditNoteRequests.projectId, creditNoteRequestLines.projectId), eq(creditNoteRequests.id, creditNoteRequestLines.requestId)),
      )
      .where(
        and(
          eq(creditNoteRequestLines.projectId, projectId),
          inArray(creditNoteRequestLines.invoiceId, ids),
          eq(creditNoteRequests.status, "pending"),
          exceptRequestId ? ne(creditNoteRequests.id, exceptRequestId) : undefined,
        ),
      )
      .groupBy(creditNoteRequestLines.invoiceLineId),
  ]);
  return lines.map((line) => {
    const c = credited.find((r) => r.lineId === line.id);
    const done = { base: c?.base ?? 0, vat: c?.vat ?? 0, total: c?.total ?? 0 };
    const held = reserved.find((r) => r.lineId === line.id)?.amount ?? 0;
    return { ...line, credited: done, reserved: held, remaining: line.total - done.total - held };
  });
}

/* ------------------------------------------------------------------ */
/* 2. Rebaja desde el panel                                            */
/* ------------------------------------------------------------------ */

export type ManualCreditNoteResult = { requestId: string; adjustmentId: string; lotCreditId: string; total: number };

const isPaymentReversed = async (tx: Db, projectId: string, paymentId: string) =>
  (
    await tx
      .select({ id: adjustments.id })
      .from(adjustments)
      .where(and(eq(adjustments.projectId, projectId), eq(adjustments.paymentId, paymentId), eq(adjustments.kind, "payment_reversal")))
  ).length > 0;

/**
 * Rebaja de algo ya pagado y facturado: una nota crédito parcial sobre una o
 * varias líneas de una factura aceptada, con motivo obligatorio. Solo
 * superadmin y admin, en el proyecto de la sesión. En la misma transacción:
 * el ajuste inmutable (`credit_note`, sin cuota: lo pagado no cambia), el saldo
 * a favor del lote por lo rebajado (con su desglose de capital y mora y su
 * origen: el ajuste de rebaja), su alerta, la solicitud de la nota con sus
 * líneas y todo en `audit_log`. Con el lote y la factura bloqueados, ninguna
 * línea queda acreditada por encima de su total. La nota se crea aparte.
 */
export async function issueManualCreditNote(
  db: Db,
  session: ProjectSession,
  raw: unknown,
  now: Date = new Date(),
): Promise<ManualCreditNoteResult> {
  assertRole(session, WRITE_ROLES);
  const input: ManualCreditNoteInput = manualCreditNoteSchema.parse(raw);
  const { projectId } = session;

  const [target] = await db
    .select({ lotId: invoices.lotId })
    .from(invoices)
    .where(and(eq(invoices.projectId, projectId), eq(invoices.id, input.invoiceId)));
  if (!target) throw new UserError("La factura no existe en este proyecto.");
  const scope = { projectId, lotId: target.lotId };

  return inTransaction(db, async (tx) => {
    // El lote primero (como pagos, ajustes y saldos a favor) y luego la factura: dos rebajas sobre
    // la misma factura van una tras otra y la segunda ve lo que reservó la primera.
    await tx
      .select({ id: lots.id })
      .from(lots)
      .where(and(eq(lots.projectId, projectId), eq(lots.id, scope.lotId)))
      .for("update");
    const [invoice] = await tx
      .select({
        id: invoices.id,
        paymentId: invoices.paymentId,
        prefix: invoices.prefix,
        number: invoices.number,
        dianStatus: invoices.dianStatus,
      })
      .from(invoices)
      .where(and(eq(invoices.projectId, projectId), eq(invoices.id, input.invoiceId)))
      .for("update");
    if (!invoice) throw new UserError("La factura no existe en este proyecto.");
    if (invoice.dianStatus !== "accepted") {
      throw new UserError("Solo se emite una nota crédito sobre una factura aceptada por la DIAN.");
    }
    const { paymentId } = invoice;
    if (!paymentId) throw new UserError(APPLICATION_INVOICE_WITHOUT_CREDIT_NOTE);
    if (await isPaymentReversed(tx, projectId, paymentId)) {
      throw new UserError("El pago de esta factura fue anulado por la pasarela: su nota crédito por el total ya está en curso.");
    }

    const lines = await creditableLines(tx, projectId, [invoice.id]);
    let capital = 0;
    let interest = 0;
    const accepted = input.lines.map((requested) => {
      const line = lines.find((l) => l.id === requested.invoiceLineId);
      if (!line) throw new UserError("Una de las líneas no es de esta factura.", "lines");
      if (line.concept === "advance_payment") {
        throw new UserError("El anticipo no se rebaja: se acredita al registrar la devolución del saldo a favor.", "lines");
      }
      if (line.concept === "reservation") throw new UserError(RESERVATION_INVOICE_WITHOUT_REBATE, "lines");
      if (requested.amount > line.remaining) {
        throw new UserError(
          `La línea ${line.lineNumber} admite como máximo ${formatCOP(Math.max(0, line.remaining))}: no se acredita más que su total.`,
          "lines",
        );
      }
      if (line.concept === "late_interest") interest += requested.amount;
      else capital += requested.amount;
      return { line, amount: requested.amount };
    });
    const total = capital + interest;

    const adjustmentId = crypto.randomUUID();
    await tx.insert(adjustments).values({
      id: adjustmentId,
      ...scope,
      kind: "credit_note",
      amount: -total,
      reason: input.reason,
      paymentId,
      createdBy: session.authUserId,
      createdAt: now,
    });
    const lotCreditId = crypto.randomUUID();
    await tx.insert(lotCredits).values({
      id: lotCreditId,
      ...scope,
      adjustmentId,
      amount: total,
      refundedCapital: capital,
      refundedInterest: interest,
      creditedAt: now,
    });
    await tx.insert(paymentAlerts).values({ ...scope, kind: "credit", adjustmentId, amount: total });
    const requestId = crypto.randomUUID();
    await tx.insert(creditNoteRequests).values({
      id: requestId,
      ...scope,
      origin: "manual_adjustment",
      paymentId,
      adjustmentId,
      invoiceId: invoice.id,
      reason: input.reason,
      createdBy: session.authUserId,
      createdAt: now,
    });
    await tx.insert(creditNoteRequestLines).values(
      accepted.map((a) => ({ projectId, requestId, invoiceId: invoice.id, invoiceLineId: a.line.id, amount: a.amount })),
    );

    const label = `${invoice.prefix}${invoice.number}`;
    await recordAudit(tx, session, {
      projectId,
      action: "adjustment.created",
      entityType: "adjustment",
      entityId: adjustmentId,
      after: { kind: "credit_note", lotId: scope.lotId, paymentId: invoice.paymentId, invoiceId: invoice.id, amount: -total, reason: input.reason },
    });
    await recordAudit(tx, session, {
      projectId,
      action: "lot_credit.created",
      entityType: "lot_credit",
      entityId: lotCreditId,
      after: { lotId: scope.lotId, adjustmentId, origin: "credit_note", amount: total, capital, interest, creditedAt: now.toISOString() },
    });
    await recordAudit(tx, session, {
      projectId,
      action: "credit_note.requested",
      entityType: "credit_note_request",
      entityId: requestId,
      after: {
        origin: "manual_adjustment",
        invoiceId: invoice.id,
        invoice: label,
        adjustmentId,
        reason: input.reason,
        lines: accepted.map((a) => ({ invoiceLineId: a.line.id, lineNumber: a.line.lineNumber, amount: a.amount, maxBefore: a.line.remaining })),
        total,
      },
    });
    return { requestId, adjustmentId, lotCreditId, total };
  });
}

/* ------------------------------------------------------------------ */
/* 3. Procesar la solicitud: crear la nota                             */
/* ------------------------------------------------------------------ */

export type ProcessedCreditNoteRequest =
  | { requestId: string; status: "done"; creditNoteIds: string[]; created: boolean }
  | { requestId: string; status: "waiting"; reason: string }
  | { requestId: string; status: "not_needed"; reason: string };

export type CreditNoteRequestOptions = {
  /** Datos fiscales del emisor; por defecto, los de `src/config/fiscal.ts`. */
  issuer?: unknown;
  now?: Date;
};

type LockedRequest = {
  id: string;
  projectId: string;
  lotId: string;
  origin: Origin;
  paymentId: string;
  adjustmentId: string | null;
  refundMovementId: string | null;
  creditApplicationId: string | null;
  reservationRefundId: string | null;
  invoiceId: string | null;
  reason: string | null;
  status: "pending" | "done" | "not_needed";
};

type Item = { line: CreditableLine; amount: number };
type Plan =
  | { kind: "wait"; reason: string }
  | { kind: "not_needed"; reason: string }
  | { kind: "notes"; notes: { invoiceId: string; items: Item[]; code: CorrectionCode; note: string }[]; invoiceId: string | null };

function requireIssuer(raw: unknown): InvoiceIssuer {
  const parsed = raw === undefined ? parseInvoiceIssuer() : parseInvoiceIssuer(raw);
  if (!parsed.ok) {
    throw new InvoicingError("issuer_incomplete", `Datos fiscales del emisor incompletos: ${parsed.problems.join(" ")}`);
  }
  return parsed.issuer;
}

type InvoiceState = { id: string; paymentId: string | null; dianStatus: DianStatus; total: number };

/** Bloquea las facturas (en orden de id, para no cruzar bloqueos) y devuelve su estado. */
async function lockInvoices(tx: Db, projectId: string, ids: readonly string[]): Promise<InvoiceState[]> {
  if (ids.length === 0) return [];
  return tx
    .select({ id: invoices.id, paymentId: invoices.paymentId, dianStatus: invoices.dianStatus, total: invoices.total })
    .from(invoices)
    .where(and(eq(invoices.projectId, projectId), inArray(invoices.id, [...new Set(ids)].sort())))
    .orderBy(asc(invoices.id))
    .for("update");
}

async function invoiceOfPayment(tx: Db, projectId: string, paymentId: string) {
  const [invoice] = await tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(and(eq(invoices.projectId, projectId), eq(invoices.paymentId, paymentId)));
  if (invoice) return { invoiceId: invoice.id, pendingRequest: false };
  const [request] = await tx
    .select({ status: invoiceRequests.status })
    .from(invoiceRequests)
    .where(and(eq(invoiceRequests.projectId, projectId), eq(invoiceRequests.paymentId, paymentId)));
  return { invoiceId: null, pendingRequest: request?.status === "pending" };
}

/** Reversión: todo lo que quede sin acreditar de la factura del pago. */
const planReversal = (tx: Db, request: LockedRequest) => planWholeInvoice(tx, request, REVERSAL_NOTE);

/** Devolución del pago de una reserva: todo lo que quede sin acreditar de su factura (su única línea). */
const planReservationRefund = (tx: Db, request: LockedRequest) => planWholeInvoice(tx, request, RESERVATION_REFUND_NOTE);

/**
 * Todo lo que quede sin acreditar de la factura del pago: anulación (concepto 2)
 * si cubre la factura entera; si otras notas ya acreditaron una parte, devolución
 * parcial (1). Espera mientras la factura no exista o no esté aceptada.
 */
async function planWholeInvoice(tx: Db, request: LockedRequest, text: string): Promise<Plan> {
  const { invoiceId, pendingRequest } = await invoiceOfPayment(tx, request.projectId, request.paymentId);
  if (!invoiceId) {
    return pendingRequest
      ? { kind: "wait", reason: "En espera: la factura del pago aún no se ha creado." }
      : { kind: "not_needed", reason: "El pago no tiene factura: no hay nada que acreditar." };
  }
  const [invoice] = await lockInvoices(tx, request.projectId, [invoiceId]);
  if (!invoice) throw new InvoicingError("inconsistent_data", "La factura del pago no existe.");
  if (invoice.dianStatus === "rejected") return { kind: "not_needed", reason: "La DIAN rechazó la factura: no hay nada que acreditar." };
  if (invoice.dianStatus !== "accepted") return { kind: "wait", reason: WAITING_FOR_INVOICE };
  const lines = await creditableLines(tx, request.projectId, [invoiceId], request.id);
  const items = lines.filter((l) => l.remaining > 0).map((line) => ({ line, amount: line.remaining }));
  if (items.length === 0) return { kind: "not_needed", reason: "La factura ya está acreditada por completo." };
  const total = items.reduce((acc, i) => acc + i.amount, 0);
  // Anulación si la nota cubre toda la factura; si otras notas ya acreditaron una parte, devolución parcial.
  const code: CorrectionCode = total === invoice.total ? "2" : "1";
  return { kind: "notes", invoiceId, notes: [{ invoiceId, items, code, note: text }] };
}

/**
 * Anulación de la factura de una aplicación de saldo a favor de rebaja (el pago
 * rebajado se revirtió): todo lo que quede sin acreditar, con el concepto 2. Si
 * la factura aún no existe o no está aceptada, espera.
 */
async function planApplicationReversal(tx: Db, request: LockedRequest): Promise<Plan> {
  if (!request.creditApplicationId) throw new InvoicingError("inconsistent_data", "La solicitud no tiene aplicación de saldo a favor.");
  const [invoice] = await tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(and(eq(invoices.projectId, request.projectId), eq(invoices.creditApplicationId, request.creditApplicationId)));
  if (!invoice) {
    const [pending] = await tx
      .select({ status: invoiceRequests.status })
      .from(invoiceRequests)
      .where(and(eq(invoiceRequests.projectId, request.projectId), eq(invoiceRequests.creditApplicationId, request.creditApplicationId)));
    return pending?.status === "pending"
      ? { kind: "wait", reason: "En espera: la factura de la aplicación aún no se ha creado." }
      : { kind: "not_needed", reason: "La aplicación no tiene factura: no hay nada que acreditar." };
  }
  const [state] = await lockInvoices(tx, request.projectId, [invoice.id]);
  if (!state) throw new InvoicingError("inconsistent_data", "La factura de la aplicación no existe.");
  if (state.dianStatus === "rejected") return { kind: "not_needed", reason: "La DIAN rechazó la factura: no hay nada que acreditar." };
  if (state.dianStatus !== "accepted") return { kind: "wait", reason: WAITING_FOR_INVOICE };
  const lines = await creditableLines(tx, request.projectId, [invoice.id], request.id);
  const items = lines.filter((l) => l.remaining > 0).map((line) => ({ line, amount: line.remaining }));
  if (items.length === 0) return { kind: "not_needed", reason: "La factura ya está acreditada por completo." };
  // `invoice_id` de la solicitud se queda en NULL: su llave apunta a facturas con pago, y esta no lo tiene.
  return { kind: "notes", invoiceId: null, notes: [{ invoiceId: invoice.id, items, code: "2", note: APPLICATION_REVERSAL_NOTE }] };
}

/** Rebaja del panel: exactamente sus líneas (ya reservadas al crearla). */
async function planManual(tx: Db, request: LockedRequest): Promise<Plan> {
  if (!request.invoiceId || !request.reason) throw new InvoicingError("inconsistent_data", "La rebaja no tiene factura o motivo.");
  const [invoice] = await lockInvoices(tx, request.projectId, [request.invoiceId]);
  if (!invoice || invoice.dianStatus !== "accepted") {
    throw new InvoicingError("inconsistent_data", "La factura de la rebaja no está aceptada por la DIAN.");
  }
  const [requested, lines] = await Promise.all([
    tx
      .select({ invoiceLineId: creditNoteRequestLines.invoiceLineId, amount: creditNoteRequestLines.amount })
      .from(creditNoteRequestLines)
      .where(and(eq(creditNoteRequestLines.projectId, request.projectId), eq(creditNoteRequestLines.requestId, request.id))),
    creditableLines(tx, request.projectId, [request.invoiceId], request.id),
  ]);
  const items = requested.map((r) => {
    const line = lines.find((l) => l.id === r.invoiceLineId);
    if (!line || r.amount > line.remaining) {
      throw new InvoicingError("inconsistent_data", "La rebaja supera lo que queda por acreditar de una línea.");
    }
    return { line, amount: r.amount };
  });
  return { kind: "notes", invoiceId: request.invoiceId, notes: [{ invoiceId: request.invoiceId, items, code: "3", note: request.reason }] };
}

/**
 * Devolución: lo devuelto se acredita sobre las líneas de anticipo de las
 * facturas del lote, empezando por la más antigua. Cada línea admite su total
 * menos lo ya acreditado, lo reservado y lo que se aplicó de su saldo a favor a
 * cuotas (eso dejó de ser anticipo). Espera si una factura que haría falta aún
 * no está aceptada. Una nota por factura tocada.
 */
async function planRefund(tx: Db, request: LockedRequest): Promise<Plan> {
  if (!request.refundMovementId) throw new InvoicingError("inconsistent_data", "La devolución no tiene movimiento.");
  const { projectId, lotId } = request;
  const [movement] = await tx
    .select({ amount: lotCreditMovements.amount })
    .from(lotCreditMovements)
    .where(and(eq(lotCreditMovements.projectId, projectId), eq(lotCreditMovements.id, request.refundMovementId)));
  if (!movement) throw new InvoicingError("inconsistent_data", "La devolución de la solicitud no existe.");

  // Saldos a favor de pagos del lote (de los más antiguos a los más recientes), sin los de pagos revertidos.
  const credits = await tx
    .select({ id: lotCredits.id, paymentId: lotCredits.paymentId, amount: lotCredits.amount })
    .from(lotCredits)
    .where(
      and(
        eq(lotCredits.projectId, projectId),
        eq(lotCredits.lotId, lotId),
        sql`${lotCredits.paymentId} is not null`,
        sql`not exists (select 1 from ${adjustments} where ${adjustments.projectId} = ${lotCredits.projectId}
          and ${adjustments.paymentId} = ${lotCredits.paymentId} and ${adjustments.kind} = 'payment_reversal')`,
      ),
    )
    .orderBy(asc(lotCredits.creditedAt), asc(lotCredits.id));
  const applied = await tx
    .select({ creditId: lotCreditMovements.lotCreditId, total: sql`sum(${lotCreditApplications.capital} + ${lotCreditApplications.interest})`.mapWith(toSafeInteger) })
    .from(lotCreditApplications)
    .innerJoin(
      lotCreditMovements,
      and(eq(lotCreditMovements.projectId, lotCreditApplications.projectId), eq(lotCreditMovements.id, lotCreditApplications.movementId)),
    )
    .where(and(eq(lotCreditApplications.projectId, projectId), eq(lotCreditApplications.lotId, lotId), movementNotCancelled))
    .groupBy(lotCreditMovements.lotCreditId);

  const paymentIds = credits.flatMap((c) => (c.paymentId ? [c.paymentId] : []));
  const invoiceRows = paymentIds.length
    ? await tx
        .select({ id: invoices.id, paymentId: invoices.paymentId })
        .from(invoices)
        .where(and(eq(invoices.projectId, projectId), inArray(invoices.paymentId, paymentIds)))
    : [];
  const states = await lockInvoices(tx, projectId, invoiceRows.map((r) => r.id));
  const lines = await creditableLines(tx, projectId, states.filter((s) => s.dianStatus === "accepted").map((s) => s.id), request.id);

  let left = movement.amount;
  const byInvoice = new Map<string, Item[]>();
  for (const credit of credits) {
    if (left === 0) break;
    const used = applied.find((a) => a.creditId === credit.id)?.total ?? 0;
    const invoice = states.find((s) => s.paymentId === credit.paymentId);
    if (invoice?.dianStatus === "rejected") continue;
    if (!invoice || invoice.dianStatus !== "accepted") {
      // Una línea anterior que aún podría acreditarse: el orden obliga a esperarla.
      if (credit.amount - used > 0) return { kind: "wait", reason: WAITING_FOR_INVOICE };
      continue;
    }
    const line = lines.find((l) => l.invoiceId === invoice.id && l.concept === "advance_payment");
    if (!line) continue;
    const take = Math.min(left, Math.max(0, line.remaining - used));
    if (take === 0) continue;
    byInvoice.set(invoice.id, [...(byInvoice.get(invoice.id) ?? []), { line, amount: take }]);
    left -= take;
  }
  if (left > 0) {
    throw new InvoicingError("inconsistent_data", `Lo devuelto supera en ${formatCOP(left)} lo que queda por acreditar de los anticipos facturados.`);
  }
  return {
    kind: "notes",
    invoiceId: null,
    notes: [...byInvoice].map(([invoiceId, items]) => ({ invoiceId, items, code: "1", note: REFUND_NOTE })),
  };
}

/**
 * Siguiente consecutivo propio de notas crédito del prefijo. DENTRO de la
 * transacción que crea la nota: el `upsert` bloquea la fila hasta el `commit` y,
 * si la nota se deshace, el número vuelve a quedar libre (sin huecos).
 */
export async function assignCreditNoteNumber(tx: Db, prefix: string): Promise<number> {
  if (!is(tx, MySqlTransaction)) throw new Error("assignCreditNoteNumber: llámala dentro de la transacción que crea la nota.");
  await tx
    .insert(creditNoteNumbering)
    .values({ prefix, lastValue: 1 })
    .onDuplicateKeyUpdate({ set: { lastValue: sql`${creditNoteNumbering.lastValue} + 1` } });
  const [row] = await tx.select({ value: creditNoteNumbering.lastValue }).from(creditNoteNumbering).where(eq(creditNoteNumbering.prefix, prefix));
  if (!row) throw new Error("No se pudo reservar el consecutivo de la nota crédito.");
  return row.value;
}

/**
 * Base e IVA de lo acreditado de una línea: si cierra la línea, lo que le queda
 * (así lo acreditado suma exactamente su base y su IVA); si no, `splitVat`.
 */
export function creditedSplit(line: Pick<CreditableLine, "base" | "vat" | "total" | "vatRatePct" | "credited">, amount: number) {
  if (amount === line.total - line.credited.total) {
    const base = line.base - line.credited.base;
    const vat = line.vat - line.credited.vat;
    if (base >= 0 && vat >= 0) return { base, vat };
  }
  return splitVat(amount, line.vatRatePct);
}

async function createNote(
  tx: Db,
  request: LockedRequest,
  note: { invoiceId: string; items: Item[]; code: CorrectionCode; note: string },
  issuer: InvoiceIssuer,
): Promise<string> {
  const id = crypto.randomUUID();
  const lines = note.items.map((item, index) => ({ ...item, ...creditedSplit(item.line, item.amount), lineNumber: index + 1 }));
  const sum = (pick: (l: (typeof lines)[number]) => number) => lines.reduce((acc, l) => acc + pick(l), 0);
  const subtotal = sum((l) => l.base);
  const vat = sum((l) => l.vat);
  const total = sum((l) => l.amount);
  const prefix = issuer.creditNotePrefix;
  const number = await assignCreditNoteNumber(tx, prefix);
  await tx.insert(creditNotes).values({
    id,
    projectId: request.projectId,
    lotId: request.lotId,
    invoiceId: note.invoiceId,
    requestId: request.id,
    origin: request.origin,
    correctionCode: note.code,
    note: note.note,
    prefix,
    number,
    subtotal,
    vat,
    total,
    createdBy: null,
  });
  await tx.insert(creditNoteLines).values(
    lines.map((l) => ({
      projectId: request.projectId,
      creditNoteId: id,
      invoiceId: note.invoiceId,
      invoiceLineId: l.line.id,
      lineNumber: l.lineNumber,
      concept: l.line.concept,
      description: l.line.description,
      base: l.base,
      vatRatePct: l.line.vatRatePct,
      vat: l.vat,
      total: l.amount,
    })),
  );
  await recordSystemAudit(tx, {
    projectId: request.projectId,
    action: "credit_note.drafted",
    entityType: "credit_note",
    entityId: id,
    after: {
      requestId: request.id,
      origin: request.origin,
      invoiceId: note.invoiceId,
      correctionCode: note.code,
      prefix,
      number,
      subtotal,
      vat,
      total,
      lines: lines.map((l) => ({ invoiceLineId: l.line.id, concept: l.line.concept, total: l.amount, remainingBefore: l.line.remaining })),
    },
  });
  return id;
}

/**
 * Crea la(s) nota(s) crédito de una solicitud, en su propia transacción con la
 * solicitud y las facturas bloqueadas. Idempotente: una solicitud resuelta
 * devuelve sus notas sin crear otras. Si la factura aún no está aceptada, la
 * solicitud espera (sin intentos ni alertas). Si falla, se deshace todo, la
 * solicitud suma un intento y guarda el error (sin datos personales) y se abre
 * la alerta `invoice_failed`. Nunca toca pagos, devoluciones ni ajustes.
 */
export async function processCreditNoteRequest(
  db: Db,
  requestId: unknown,
  options: CreditNoteRequestOptions = {},
): Promise<ProcessedCreditNoteRequest> {
  const id = z.uuid().parse(requestId);
  const now = options.now ?? new Date();
  try {
    return await inTransaction(db, async (tx): Promise<ProcessedCreditNoteRequest> => {
      const [request] = await tx
        .select({
          id: creditNoteRequests.id,
          projectId: creditNoteRequests.projectId,
          lotId: creditNoteRequests.lotId,
          origin: creditNoteRequests.origin,
          paymentId: creditNoteRequests.paymentId,
          adjustmentId: creditNoteRequests.adjustmentId,
          refundMovementId: creditNoteRequests.refundMovementId,
          creditApplicationId: creditNoteRequests.creditApplicationId,
          reservationRefundId: creditNoteRequests.reservationRefundId,
          invoiceId: creditNoteRequests.invoiceId,
          reason: creditNoteRequests.reason,
          status: creditNoteRequests.status,
          lastError: creditNoteRequests.lastError,
        })
        .from(creditNoteRequests)
        .where(eq(creditNoteRequests.id, id))
        .for("update");
      if (!request) throw new InvoicingError("inconsistent_data", "La solicitud de nota crédito no existe.");
      if (request.status === "not_needed") return { requestId: id, status: "not_needed", reason: request.lastError ?? "" };
      if (request.status === "done") {
        const notes = await tx
          .select({ id: creditNotes.id })
          .from(creditNotes)
          .where(and(eq(creditNotes.projectId, request.projectId), eq(creditNotes.requestId, id)))
          .orderBy(asc(creditNotes.number));
        return { requestId: id, status: "done", creditNoteIds: notes.map((n) => n.id), created: false };
      }

      const plan =
        request.origin === "payment_reversal"
          ? await planReversal(tx, request)
          : request.origin === "manual_adjustment"
            ? await planManual(tx, request)
            : request.origin === "application_reversal"
              ? await planApplicationReversal(tx, request)
              : request.origin === "reservation_refund"
                ? await planReservationRefund(tx, request)
                : await planRefund(tx, request);

      if (plan.kind === "wait") {
        await tx.update(creditNoteRequests).set({ lastError: plan.reason, lastAttemptAt: now }).where(eq(creditNoteRequests.id, id));
        return { requestId: id, status: "waiting", reason: plan.reason };
      }
      if (plan.kind === "not_needed") {
        await tx
          .update(creditNoteRequests)
          .set({ status: "not_needed", lastError: plan.reason, lastAttemptAt: now, processedAt: now })
          .where(eq(creditNoteRequests.id, id));
        await recordSystemAudit(tx, {
          projectId: request.projectId,
          action: "credit_note.not_needed",
          entityType: "credit_note_request",
          entityId: id,
          before: { status: "pending" },
          after: { status: "not_needed", reason: plan.reason },
        });
        return { requestId: id, status: "not_needed", reason: plan.reason };
      }

      const issuer = requireIssuer(options.issuer);
      const creditNoteIds: string[] = [];
      for (const note of plan.notes) creditNoteIds.push(await createNote(tx, request, note, issuer));
      await tx
        .update(creditNoteRequests)
        .set({
          status: "done",
          invoiceId: request.invoiceId ?? plan.invoiceId,
          processedAt: now,
          lastAttemptAt: now,
          attempts: sql`${creditNoteRequests.attempts} + 1`,
          lastError: null,
        })
        .where(eq(creditNoteRequests.id, id));
      return { requestId: id, status: "done", creditNoteIds, created: true };
    });
  } catch (error) {
    await recordFailure(db, id, error, now);
    throw error;
  }
}

async function recordFailure(db: Db, requestId: string, error: unknown, now: Date): Promise<void> {
  const failure =
    error instanceof InvoicingError
      ? error
      : new InvoicingError("inconsistent_data", `Error inesperado al crear la nota crédito: ${safeErrorDetail(error)}`);
  try {
    const request = await inTransaction(db, async (tx) => {
      const [row] = await tx
        .select({ projectId: creditNoteRequests.projectId, lotId: creditNoteRequests.lotId, paymentId: creditNoteRequests.paymentId, status: creditNoteRequests.status })
        .from(creditNoteRequests)
        .where(eq(creditNoteRequests.id, requestId))
        .for("update");
      if (!row || row.status !== "pending") return null;
      await tx
        .update(creditNoteRequests)
        .set({ attempts: sql`${creditNoteRequests.attempts} + 1`, lastError: failure.message.slice(0, 1000), lastAttemptAt: now })
        .where(eq(creditNoteRequests.id, requestId));
      return row;
    });
    if (!request) return;
    await alertInvoiceFailure(
      db,
      { projectId: request.projectId, lotId: request.lotId, creditNoteRequestId: requestId, paymentId: request.paymentId, label: "solicitada" },
      failure,
    );
  } catch (recordError) {
    console.error(`[facturación] no se pudo registrar el fallo de la nota crédito: ${safeErrorDetail(recordError)}`);
  }
}

/** Solicitudes pendientes del lote (para volver a intentarlas cuando la DIAN acepta una factura suya). */
export async function pendingCreditNoteRequestsOfLot(db: Db, projectId: string, lotId: string): Promise<string[]> {
  const rows = await db
    .select({ id: creditNoteRequests.id })
    .from(creditNoteRequests)
    .where(and(eq(creditNoteRequests.projectId, projectId), eq(creditNoteRequests.lotId, lotId), eq(creditNoteRequests.status, "pending")))
    .orderBy(asc(creditNoteRequests.createdAt), asc(creditNoteRequests.id));
  return rows.map((r) => r.id);
}
