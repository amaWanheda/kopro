import "server-only";

import { and, asc, desc, eq, ne } from "drizzle-orm";

import { STAFF_ROLES, WRITE_ROLES } from "@/config/roles";
import {
  lots,
  paymentAlerts,
  paymentIntents,
  payments,
  type ReservationRefundOrigin,
  type ReservationRefundStatus,
  reservationRefunds,
  reservations,
  reservationZones,
} from "@/db/schema";
import { toBogotaDay } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import { reservationRefundSchema } from "@/lib/validation/reservations";

import { type AuditActor, recordAudit, recordSystemAudit } from "../audit";
import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { insertUnlessDuplicate, UserError } from "../errors";
import { enqueueReservationRefundCreditNote } from "../invoicing/credit-notes";
import { assertRole } from "../session";
import { inTransaction } from "../transaction";

/**
 * Devoluciones del pago de una reserva (`reservation_refunds`). Siempre por el
 * total del pago; se hacen fuera de Kopro y la administración las registra.
 * No usan los saldos a favor: el dinero de una reserva nunca se imputa a
 * cuotas ni queda a favor del lote.
 *
 * - Nace pendiente, con su alerta, en la misma transacción que la causa
 *   (cancelación con derecho a devolución, cierre por mantenimiento, pago
 *   tardío o repetido). Una por pago.
 * - Al registrarla se cierra la alerta y se deja la solicitud de nota crédito.
 * - Si la pasarela revierte el pago, la pendiente pasa a `not_needed`.
 */

const REFUND_UNIQUE = "reservation_refunds_payment_id_unique";
const ALERT_TX_UNIQUE = "payment_alerts_kind_tx_unique";

/** Motivo de la alerta, sin datos personales. */
const ALERT_REASONS: Record<ReservationRefundOrigin, string> = {
  resident_cancelled: "El residente canceló la reserva pagada dentro del plazo: se le devuelve todo.",
  staff_cancelled: "La administración canceló la reserva pagada: se le devuelve todo.",
  maintenance: "Un cierre por mantenimiento canceló la reserva pagada: se le devuelve todo.",
  late_payment: "El pago llegó después de vencer el apartado y la reserva no se pudo confirmar: se devuelve todo.",
  extra_payment: "La reserva ya estaba pagada: este segundo pago se devuelve completo.",
};

/** Pago de una reserva, como lo necesita una devolución. */
export type ReservationPayment = {
  id: string;
  intentId: string;
  providerTransactionId: string;
  amount: number;
  paidAt: Date;
};

export async function loadReservationPayment(tx: Db, projectId: string, paymentId: string): Promise<ReservationPayment> {
  const [payment] = await tx
    .select({
      id: payments.id,
      intentId: payments.intentId,
      providerTransactionId: payments.providerTransactionId,
      amount: payments.amount,
      paidAt: payments.paidAt,
    })
    .from(payments)
    .where(and(eq(payments.projectId, projectId), eq(payments.id, paymentId)));
  if (!payment) throw new Error("El pago de la reserva no existe en su proyecto.");
  return payment;
}

async function audit(tx: Db, actor: AuditActor | null, entry: Parameters<typeof recordSystemAudit>[1]): Promise<void> {
  if (actor) await recordAudit(tx, actor, entry);
  else await recordSystemAudit(tx, entry);
}

/**
 * Dentro de la transacción de la causa: la devolución pendiente por el total
 * del pago y su alerta. Idempotente por pago (no crea otra si ya existe).
 */
export async function openReservationRefund(
  tx: Db,
  actor: AuditActor | null,
  scope: { projectId: string; lotId: string; reservationId: string },
  payment: ReservationPayment,
  origin: ReservationRefundOrigin,
): Promise<{ id: string; amount: number } | null> {
  const refund = { id: crypto.randomUUID(), amount: payment.amount };
  const created = await insertUnlessDuplicate(REFUND_UNIQUE, () =>
    tx.insert(reservationRefunds).values({ ...refund, ...scope, paymentId: payment.id, origin }),
  );
  if (!created) return null;
  await insertUnlessDuplicate(ALERT_TX_UNIQUE, () =>
    tx.insert(paymentAlerts).values({
      projectId: scope.projectId,
      lotId: scope.lotId,
      kind: "reservation_refund",
      intentId: payment.intentId,
      paymentId: payment.id,
      providerTransactionId: payment.providerTransactionId,
      amount: payment.amount,
      reason: ALERT_REASONS[origin],
    }),
  );
  await audit(tx, actor, {
    projectId: scope.projectId,
    action: "reservation_refund.created",
    entityType: "reservation_refund",
    entityId: refund.id,
    after: { reservationId: scope.reservationId, lotId: scope.lotId, paymentId: payment.id, amount: payment.amount, origin, status: "pending" },
  });
  return refund;
}

/**
 * Reversión del pago por la pasarela: la devolución pendiente ya no hace falta
 * (el dinero volvió por la pasarela). Devuelve el estado que tenía, o null si no había.
 */
export async function settleRefundOnReversal(tx: Db, projectId: string, paymentId: string, now: Date): Promise<ReservationRefundStatus | null> {
  const [refund] = await tx
    .select({ id: reservationRefunds.id, status: reservationRefunds.status })
    .from(reservationRefunds)
    .where(and(eq(reservationRefunds.projectId, projectId), eq(reservationRefunds.paymentId, paymentId)))
    .for("update");
  if (!refund) return null;
  if (refund.status === "pending") {
    await tx
      .update(reservationRefunds)
      .set({ status: "not_needed", note: "La pasarela anuló el pago: el dinero volvió por ella.", resolvedAt: now })
      .where(eq(reservationRefunds.id, refund.id));
    await recordSystemAudit(tx, {
      projectId,
      action: "reservation_refund.not_needed",
      entityType: "reservation_refund",
      entityId: refund.id,
      before: { status: "pending" },
      after: { status: "not_needed", reason: "payment_reversed" },
    });
  }
  return refund.status;
}

/** Devolución como la ve el panel (sin datos personales del residente). */
export type ReservationRefundRow = {
  id: string;
  reservationId: string;
  zoneName: string;
  reservationStart: Date;
  blockNumber: string;
  lotNumber: string;
  amount: number;
  origin: ReservationRefundOrigin;
  status: ReservationRefundStatus;
  paymentReference: string;
  paidAt: Date;
  /** Día (Bogotá) del pago: la devolución no puede ser anterior. */
  paidOn: string;
  refundedOn: string | null;
  method: "bank_transfer" | "other" | null;
  reference: string | null;
  note: string | null;
  createdAt: Date;
};

/** Panel: devoluciones del proyecto, primero las pendientes (todas) y luego las últimas resueltas. */
export async function listReservationRefunds(db: Db, session: ProjectSession): Promise<ReservationRefundRow[]> {
  assertRole(session, STAFF_ROLES);
  const select = {
    id: reservationRefunds.id,
    reservationId: reservationRefunds.reservationId,
    zoneName: reservationZones.name,
    reservationStart: reservations.startsAt,
    blockNumber: lots.blockNumber,
    lotNumber: lots.lotNumber,
    amount: reservationRefunds.amount,
    origin: reservationRefunds.origin,
    status: reservationRefunds.status,
    paymentReference: paymentIntents.reference,
    paidAt: payments.paidAt,
    refundedOn: reservationRefunds.refundedOn,
    method: reservationRefunds.method,
    reference: reservationRefunds.reference,
    note: reservationRefunds.note,
    createdAt: reservationRefunds.createdAt,
  };
  const base = () =>
    db
      .select(select)
      .from(reservationRefunds)
      .innerJoin(
        reservations,
        and(eq(reservations.projectId, reservationRefunds.projectId), eq(reservations.id, reservationRefunds.reservationId)),
      )
      .innerJoin(reservationZones, and(eq(reservationZones.projectId, reservations.projectId), eq(reservationZones.id, reservations.zoneId)))
      .innerJoin(lots, and(eq(lots.projectId, reservationRefunds.projectId), eq(lots.id, reservationRefunds.lotId)))
      .innerJoin(payments, and(eq(payments.projectId, reservationRefunds.projectId), eq(payments.id, reservationRefunds.paymentId)))
      .innerJoin(paymentIntents, and(eq(paymentIntents.projectId, payments.projectId), eq(paymentIntents.id, payments.intentId)));
  const [pending, resolved] = await Promise.all([
    base()
      .where(and(eq(reservationRefunds.projectId, session.projectId), eq(reservationRefunds.status, "pending")))
      .orderBy(asc(reservationRefunds.createdAt)),
    base()
      .where(and(eq(reservationRefunds.projectId, session.projectId), ne(reservationRefunds.status, "pending")))
      .orderBy(desc(reservationRefunds.resolvedAt))
      .limit(20),
  ]);
  return [...pending, ...resolved].map((r) => ({ ...r, paidOn: toBogotaDay(r.paidAt) }));
}

/**
 * Panel (superadmin y admin): registra una devolución ya hecha fuera de Kopro,
 * con fecha (no futura ni anterior al pago), medio y referencia opcional. En la
 * misma transacción: la devolución pasa a `done` (una sola vez), se cierra su
 * alerta y se deja la solicitud de nota crédito por el total de la factura.
 * Devuelve la solicitud, para avisar a la facturación después del commit.
 */
export async function recordReservationRefund(
  db: Db,
  session: ProjectSession,
  raw: unknown,
  now: Date = new Date(),
): Promise<{ creditNoteRequestId: string }> {
  assertRole(session, WRITE_ROLES);
  const input = reservationRefundSchema.parse(raw);
  const { projectId } = session;
  return inTransaction(db, async (tx) => {
    const [refund] = await tx
      .select({
        id: reservationRefunds.id,
        lotId: reservationRefunds.lotId,
        reservationId: reservationRefunds.reservationId,
        paymentId: reservationRefunds.paymentId,
        amount: reservationRefunds.amount,
        status: reservationRefunds.status,
      })
      .from(reservationRefunds)
      .where(and(eq(reservationRefunds.projectId, projectId), eq(reservationRefunds.id, input.refundId)))
      .for("update");
    if (!refund) throw new UserError("La devolución no existe.");
    if (refund.status !== "pending") throw new UserError("Esta devolución ya está registrada o ya no hace falta.");
    const payment = await loadReservationPayment(tx, projectId, refund.paymentId);
    const today = toBogotaDay(now);
    if (input.refundedOn > today) throw new UserError("La fecha de la devolución no puede ser futura.", "refundedOn");
    if (input.refundedOn < toBogotaDay(payment.paidAt)) {
      throw new UserError("La fecha de la devolución no puede ser anterior al pago.", "refundedOn");
    }

    await tx
      .update(reservationRefunds)
      .set({
        status: "done",
        refundedOn: input.refundedOn,
        method: input.method,
        reference: input.reference,
        recordedBy: session.authUserId,
        resolvedAt: now,
      })
      .where(eq(reservationRefunds.id, refund.id));
    const [alert] = await tx
      .select({ id: paymentAlerts.id, reviewedAt: paymentAlerts.reviewedAt })
      .from(paymentAlerts)
      .where(
        and(
          eq(paymentAlerts.projectId, projectId),
          eq(paymentAlerts.kind, "reservation_refund"),
          eq(paymentAlerts.providerTransactionId, payment.providerTransactionId),
        ),
      )
      .for("update");
    if (alert && !alert.reviewedAt) {
      await tx.update(paymentAlerts).set({ reviewedAt: now, reviewedBy: session.authUserId }).where(eq(paymentAlerts.id, alert.id));
    }
    const creditNoteRequestId = await enqueueReservationRefundCreditNote(tx, session, {
      lotId: refund.lotId,
      paymentId: refund.paymentId,
      reservationRefundId: refund.id,
    });
    await recordAudit(tx, session, {
      projectId,
      action: "reservation_refund.recorded",
      entityType: "reservation_refund",
      entityId: refund.id,
      before: { status: "pending" },
      after: {
        status: "done",
        reservationId: refund.reservationId,
        paymentId: refund.paymentId,
        amount: refund.amount,
        refundedOn: input.refundedOn,
        method: input.method,
        hasReference: input.reference !== null,
        alertClosed: alert !== undefined && !alert.reviewedAt,
        creditNoteRequestId,
      },
    });
    return { creditNoteRequestId };
  });
}

/** Texto para la confirmación de un cierre: cuántas devoluciones y por cuánto. */
export function refundSummary(count: number, total: number): string {
  return count === 0
    ? ""
    : `Se ${count === 1 ? "generará 1 devolución" : `generarán ${count} devoluciones`} por ${formatCOP(total)} en total.`;
}
