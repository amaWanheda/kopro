import "server-only";

import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { WRITE_ROLES } from "@/config/roles";
import {
  type ADJUSTMENT_KINDS,
  adjustments,
  lots,
  paymentAlerts,
  paymentIntents,
  payments,
  type PAYMENT_ALERT_KINDS,
  type PaymentPurpose,
  reservationRefunds,
} from "@/db/schema";

import { recordAudit } from "../audit";
import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { UserError } from "../errors";
import { assertRole } from "../session";
import { inTransaction } from "../transaction";

export type PaymentAlertKind = (typeof PAYMENT_ALERT_KINDS)[number];

export type PaymentAlertRow = {
  id: string;
  kind: PaymentAlertKind;
  lotId: string;
  lotLabel: string;
  reference: string | null;
  transactionId: string | null;
  /** Motivo para la administración (pago pendiente de aplicar, parámetro faltante, saldo a favor de un pago anulado). */
  reason: string | null;
  /** Motivo del ajuste, en el saldo a favor que dejó un ajuste (mora pagada de más). */
  adjustmentReason: string | null;
  /** Tipo de ese ajuste: `credit_note` es una rebaja con nota crédito. */
  adjustmentKind: (typeof ADJUSTMENT_KINDS)[number] | null;
  /** Solo en `unprocessable`: el pago ya se aplicó (p. ej. al reprocesarlo). */
  applied: boolean;
  amount: number | null;
  expectedAmount: number | null;
  /** Qué pagaba el intento de la alerta (cuotas o una reserva); null si no es de un intento. */
  purpose: PaymentPurpose | null;
  /** Solo en `reservation_refund`: la devolución sigue pendiente (la alerta se cierra al registrarla). */
  refundPending: boolean;
  createdAt: Date;
  reviewedAt: Date | null;
};

/** Alertas de pagos del proyecto de la sesión: primero las pendientes, luego las más nuevas. */
export async function listPaymentAlerts(db: Db, session: ProjectSession): Promise<PaymentAlertRow[]> {
  const rows = await db
    .select({
      id: paymentAlerts.id,
      kind: paymentAlerts.kind,
      lotId: paymentAlerts.lotId,
      block: lots.blockNumber,
      lot: lots.lotNumber,
      reference: paymentIntents.reference,
      transactionId: paymentAlerts.providerTransactionId,
      reason: paymentAlerts.reason,
      adjustmentReason: adjustments.reason,
      adjustmentKind: adjustments.kind,
      applied: sql<boolean>`${payments.id} is not null`,
      amount: paymentAlerts.amount,
      expectedAmount: paymentAlerts.expectedAmount,
      purpose: paymentIntents.purpose,
      refundPending: sql<number>`exists (select 1 from ${reservationRefunds} where ${reservationRefunds.projectId} = ${paymentAlerts.projectId}
        and ${reservationRefunds.paymentId} = ${paymentAlerts.paymentId} and ${reservationRefunds.status} = 'pending')`,
      createdAt: paymentAlerts.createdAt,
      reviewedAt: paymentAlerts.reviewedAt,
    })
    .from(paymentAlerts)
    .innerJoin(lots, and(eq(lots.projectId, paymentAlerts.projectId), eq(lots.id, paymentAlerts.lotId)))
    .leftJoin(
      adjustments,
      and(eq(adjustments.projectId, paymentAlerts.projectId), eq(adjustments.id, paymentAlerts.adjustmentId)),
    )
    .leftJoin(
      paymentIntents,
      and(eq(paymentIntents.projectId, paymentAlerts.projectId), eq(paymentIntents.id, paymentAlerts.intentId)),
    )
    .leftJoin(
      payments,
      and(
        eq(payments.projectId, paymentAlerts.projectId),
        eq(payments.provider, "wompi"),
        eq(payments.providerTransactionId, paymentAlerts.providerTransactionId),
      ),
    )
    .where(eq(paymentAlerts.projectId, session.projectId))
    .orderBy(sql`${paymentAlerts.reviewedAt} is not null`, desc(paymentAlerts.createdAt))
    .limit(500);
  return rows.map(({ block, lot, refundPending, ...r }) => ({
    ...r,
    refundPending: Boolean(Number(refundPending)),
    lotLabel: `Manzana ${block} · Lote ${lot}`,
  }));
}

/** Cuántas alertas sin revisar tiene el proyecto (indicador de la barra lateral). */
export async function countOpenPaymentAlerts(db: Db, session: ProjectSession): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(paymentAlerts)
    .where(and(eq(paymentAlerts.projectId, session.projectId), isNull(paymentAlerts.reviewedAt)));
  return row?.n ?? 0;
}

/** La alerta de una devolución de reserva se cierra al registrar la devolución. */
export const RESERVATION_REFUND_ALERT_OPEN =
  "Esta devolución sigue pendiente: regístrala en Reservas › Devoluciones pendientes y la alerta se cerrará sola.";

export const reviewAlertSchema = z.object({ alertId: z.uuid("Alerta inválida.") });

/** Marca una alerta del proyecto de la sesión como revisada, una sola vez, con registro en `audit_log`. */
export async function reviewPaymentAlert(db: Db, session: ProjectSession, input: unknown): Promise<void> {
  assertRole(session, WRITE_ROLES);
  const { alertId } = reviewAlertSchema.parse(input);
  await inTransaction(db, async (tx) => {
    const [alert] = await tx
      .select({
        id: paymentAlerts.id,
        kind: paymentAlerts.kind,
        paymentId: paymentAlerts.paymentId,
        reviewedAt: paymentAlerts.reviewedAt,
      })
      .from(paymentAlerts)
      .where(and(eq(paymentAlerts.projectId, session.projectId), eq(paymentAlerts.id, alertId)))
      .for("update");
    if (!alert) throw new UserError("La alerta no existe.");
    if (alert.reviewedAt) throw new UserError("La alerta ya estaba revisada.");
    if (alert.kind === "unprocessable") {
      throw new UserError("Este pago está pendiente de aplicar: usa «Reprocesar».");
    }
    if (alert.kind === "reservation_refund" && alert.paymentId) {
      const [pending] = await tx
        .select({ id: reservationRefunds.id })
        .from(reservationRefunds)
        .where(
          and(
            eq(reservationRefunds.projectId, session.projectId),
            eq(reservationRefunds.paymentId, alert.paymentId),
            eq(reservationRefunds.status, "pending"),
          ),
        );
      if (pending) throw new UserError(RESERVATION_REFUND_ALERT_OPEN);
    }
    const reviewedAt = new Date();
    await tx
      .update(paymentAlerts)
      .set({ reviewedAt, reviewedBy: session.authUserId })
      .where(eq(paymentAlerts.id, alert.id));
    await recordAudit(tx, session, {
      projectId: session.projectId,
      action: "payment_alert.reviewed",
      entityType: "payment_alert",
      entityId: alert.id,
      before: { reviewedAt: null },
      after: { kind: alert.kind, reviewedAt: reviewedAt.toISOString() },
    });
  });
}
