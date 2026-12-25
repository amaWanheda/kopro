import "server-only";

import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { WRITE_ROLES } from "@/config/roles";
import { paymentAlerts, paymentIntents, payments, paymentWebhookEvents } from "@/db/schema";
import { copToCents } from "@/lib/money";

import { recordAudit } from "../audit";
import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { safeErrorDetail, UserError } from "../errors";
import { assertRole } from "../session";
import { inTransaction } from "../transaction";

import { announceApprovedPayment, closeIntent, type PaymentApprovedHook, planApprovedPayment, writeApprovedPayment } from "./webhook";
import type { WompiTransaction } from "./wompi/client";
import { WOMPI_CURRENCY } from "./wompi/signature";

export const reprocessAlertSchema = z.object({ alertId: z.uuid("Alerta inválida.") });

export type ReprocessResult =
  | { status: "applied"; receiptNumber: number }
  | { status: "already_applied" }
  | { status: "not_approved"; transactionStatus: WompiTransaction["status"] };

export type ReprocessDeps = {
  /** Consulta la transacción en la API de Wompi con la llave privada. */
  getTransaction: (id: string) => Promise<WompiTransaction | null>;
  /** Aviso del pago aplicado, después de confirmar su transacción (el evento que lo factura). */
  onPaymentApproved?: PaymentApprovedHook;
};

const NOT_REPROCESSABLE = "Esta alerta no es de un pago pendiente de aplicar.";

/**
 * Reprocesa un pago aprobado que quedó pendiente de aplicar (p. ej. faltaba el
 * IBC). Vuelve a consultar la transacción en Wompi y la aplica con la misma
 * lógica que el webhook (`planApprovedPayment` + `writeApprovedPayment`), en
 * una sola transacción de base de datos. Idempotente: si el pago ya existe, no
 * hace nada. Solo superadmin/admin, en el proyecto de la sesión; `audit_log`.
 */
export async function reprocessUnappliedPayment(
  db: Db,
  session: ProjectSession,
  input: unknown,
  deps: ReprocessDeps,
): Promise<ReprocessResult> {
  assertRole(session, WRITE_ROLES);
  const { alertId } = reprocessAlertSchema.parse(input);

  const [alert] = await db
    .select()
    .from(paymentAlerts)
    .where(and(eq(paymentAlerts.projectId, session.projectId), eq(paymentAlerts.id, alertId)));
  if (!alert) throw new UserError("La alerta no existe.");
  const transactionId = alert.providerTransactionId;
  if (alert.kind !== "unprocessable" || !transactionId || !alert.intentId) throw new UserError(NOT_REPROCESSABLE);
  const intentId = alert.intentId;

  if (await paymentExists(db, session.projectId, transactionId)) {
    await inTransaction(db, (tx) => closeAlert(tx, session, alert.id, { result: "already_applied" }));
    return { status: "already_applied" };
  }

  let transaction: WompiTransaction | null;
  try {
    transaction = await deps.getTransaction(transactionId);
  } catch (error) {
    console.error(`[pagos] reprocesar: no se pudo consultar Wompi: ${safeErrorDetail(error)}`);
    throw new UserError("No pudimos consultar Wompi. Intenta de nuevo en unos minutos.");
  }
  if (!transaction) throw new UserError("Wompi no encuentra esta transacción. Revísala con Wompi.");
  const confirmed = transaction;

  // Repetible ante un deadlock: la consulta a Wompi queda fuera de la transacción.
  let approved: { projectId: string; paymentId: string } | null = null;
  const result = await inTransaction(db, async (tx): Promise<ReprocessResult> => {
    approved = null;
    const [intent] = await tx
      .select()
      .from(paymentIntents)
      .where(and(eq(paymentIntents.projectId, session.projectId), eq(paymentIntents.id, intentId)))
      .for("update");
    if (!intent) throw new UserError(NOT_REPROCESSABLE);
    // Otro reproceso pudo terminar mientras se esperaba el bloqueo.
    if (await paymentExists(tx, session.projectId, transactionId)) {
      await closeAlert(tx, session, alert.id, { result: "already_applied" });
      return { status: "already_applied" };
    }
    if (intent.status !== "pending" || intent.providerTransactionId !== confirmed.id) {
      throw new UserError("El pago ya no está pendiente de aplicar. Revisa con Wompi.");
    }
    if (confirmed.status !== "approved") {
      if (confirmed.status !== "pending") await closeIntent(tx, intent, confirmed, session);
      await closeAlert(tx, session, alert.id, { result: "not_approved", transactionStatus: confirmed.status });
      return { status: "not_approved", transactionStatus: confirmed.status };
    }
    if (
      confirmed.reference !== intent.reference ||
      confirmed.currency !== WOMPI_CURRENCY ||
      confirmed.amountInCents !== copToCents(intent.amount)
    ) {
      throw new UserError("Los datos de Wompi no coinciden con este pago. Revísalo con Wompi antes de aplicarlo.");
    }

    // Misma fecha que habría usado el webhook: la de Wompi o la del evento firmado.
    const [event] = await tx
      .select({ eventAt: paymentWebhookEvents.eventAt })
      .from(paymentWebhookEvents)
      .where(and(eq(paymentWebhookEvents.provider, "wompi"), eq(paymentWebhookEvents.providerTransactionId, confirmed.id)));
    const paidAt = confirmed.finalizedAt ?? event?.eventAt ?? alert.createdAt;

    const planned = await planApprovedPayment(tx, { projectId: intent.projectId, lotId: intent.lotId }, intent.id, intent.amount, paidAt);
    if (!planned.ok) throw new UserError(`Aún no se puede aplicar: ${planned.reason}`);
    const { paymentId, receiptNumber } = await writeApprovedPayment(tx, intent, confirmed, paidAt, planned.plan, session);
    await closeAlert(tx, session, alert.id, { result: "applied", paymentId, receiptNumber });
    approved = { projectId: intent.projectId, paymentId };
    return { status: "applied", receiptNumber };
  });
  await announceApprovedPayment(deps.onPaymentApproved, approved);
  return result;
}

async function paymentExists(db: Db, projectId: string, transactionId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: payments.id })
    .from(payments)
    .where(
      and(eq(payments.projectId, projectId), eq(payments.provider, "wompi"), eq(payments.providerTransactionId, transactionId)),
    );
  return row !== undefined;
}

/** Marca la alerta como revisada (si sigue abierta) y registra el reproceso en `audit_log`. */
async function closeAlert(db: Db, session: ProjectSession, alertId: string, after: Record<string, unknown>) {
  const [locked] = await db
    .select({ reviewedAt: paymentAlerts.reviewedAt })
    .from(paymentAlerts)
    .where(eq(paymentAlerts.id, alertId))
    .for("update");
  const reviewedAt = new Date();
  if (locked && !locked.reviewedAt) {
    await db.update(paymentAlerts).set({ reviewedAt, reviewedBy: session.authUserId }).where(eq(paymentAlerts.id, alertId));
  }
  await recordAudit(db, session, {
    projectId: session.projectId,
    action: "payment.reprocessed",
    entityType: "payment_alert",
    entityId: alertId,
    before: { reviewedAt: locked?.reviewedAt?.toISOString() ?? null },
    after: { ...after, reviewedAt: (locked?.reviewedAt ?? reviewedAt).toISOString() },
  });
}
