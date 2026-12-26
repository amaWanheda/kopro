import "server-only";

import { and, eq, isNull, max, sql } from "drizzle-orm";

import {
  adjustments,
  ibcRates,
  lotCreditMovements,
  lotCredits,
  lots,
  paymentAlerts,
  paymentAllocations,
  paymentIntentAllocations,
  paymentIntents,
  payments,
  paymentWebhookEvents,
  projects,
  rateUsages,
  receipts,
} from "@/db/schema";
import { toBogotaDay } from "@/lib/dates";
import { copToCents, formatCOP } from "@/lib/money";

import { type AuditActor, type AuditEntry, recordAudit, recordSystemAudit } from "../audit";
import type { Db } from "../auth/types";
import { sumInt } from "../db-values";
import { insertUnlessDuplicate, safeErrorDetail } from "../errors";
import { enqueueApplicationReversalCreditNotes, enqueueReversalCreditNote } from "../invoicing/credit-notes";
import { enqueueInvoiceRequest } from "../invoicing/requests";
import { releaseReversedReservation, settleReservationPayment } from "../reservations/bookings";
import { settleRefundOnReversal } from "../reservations/refunds";
import { inTransaction } from "../transaction";

import { type AllocationLine, allocatePayment } from "./allocation";
import { lotStatement } from "./balance";
import { residentView } from "./fee-visibility";
import { LateInterestConfigError, MissingIbcError, newRateUsage, type RateUsage } from "./late-interest";
import { loadInterestTerms, loadLotCredits, loadLotLedger, movementNotCancelled } from "./lot-fees";
import type { WompiTransaction } from "./wompi/client";
import { transactionEventDataSchema, verifyEventChecksum, wompiEventSchema } from "./wompi/events";
import { WOMPI_CURRENCY } from "./wompi/signature";

export type WebhookDeps = {
  eventsSecret: string;
  environment: "sandbox" | "production";
  /** Consulta la transacción en la API de Wompi con la llave privada. */
  getTransaction: (id: string) => Promise<WompiTransaction | null>;
  /**
   * Aviso de un pago aprobado, DESPUÉS de confirmar su transacción (en la app,
   * el evento de Inngest que lo factura). No debe lanzar; si lo hace, el pago
   * ya quedó registrado y el barrido de facturación recoge su solicitud.
   */
  onPaymentApproved?: PaymentApprovedHook;
  /**
   * Aviso de una solicitud de nota crédito (reversión de un pago facturado),
   * DESPUÉS de confirmar la reversión. Igual que `onPaymentApproved`: no debe
   * lanzar; si falla, el barrido de facturación recoge la solicitud.
   */
  onCreditNoteRequested?: CreditNoteRequestedHook;
  /** Reloj (pruebas): decide si el apartado de una reserva sigue vigente. Por defecto, ahora. */
  now?: () => Date;
};

/** Ids de la solicitud de nota crédito ya confirmada en la base. */
export type CreditNoteRequestedHook = (request: { projectId: string; requestId: string }) => Promise<void>;

/** Llama al aviso sin que un fallo afecte a lo ya confirmado. */
export async function announceCreditNoteRequest(
  hook: CreditNoteRequestedHook | undefined,
  request: { projectId: string; requestId: string } | null,
): Promise<void> {
  if (!hook || !request) return;
  try {
    await hook(request);
  } catch (error) {
    console.error(`[webhook] no se pudo avisar de la nota crédito ${request.requestId}: ${safeErrorDetail(error)}`);
  }
}

/** Ids del pago aprobado ya confirmado en la base. */
export type PaymentApprovedHook = (payment: { projectId: string; paymentId: string }) => Promise<void>;

/** Llama al aviso sin que un fallo afecte al pago, que ya está confirmado. */
export async function announceApprovedPayment(
  hook: PaymentApprovedHook | undefined,
  payment: { projectId: string; paymentId: string } | null,
): Promise<void> {
  if (!hook || !payment) return;
  try {
    await hook(payment);
  } catch (error) {
    console.error(`[webhook] no se pudo avisar del pago ${payment.paymentId}: ${safeErrorDetail(error)}`);
  }
}

/** Qué pasó con una transacción final. Solo para pruebas y registros. */
export type WebhookOutcome =
  | "applied"
  | "unapplied"
  | "closed"
  | "mismatch"
  | "intent_closed"
  | "unknown_reference"
  | "duplicate";

const EVENT_ENVIRONMENT = { sandbox: "test", production: "prod" } as const;

export type Intent = typeof paymentIntents.$inferSelect;

/** Quién hace el cambio: un usuario del panel o el sistema (webhook). */
export type Actor = AuditActor | null;

async function audit(db: Db, actor: Actor, entry: AuditEntry): Promise<void> {
  if (actor) await recordAudit(db, actor, entry);
  else await recordSystemAudit(db, entry);
}

/** Imputación calculada de un pago aprobado, lista para escribirse. */
export type PaymentPlan = {
  /** Día al que se liquidó la mora. */
  asOf: string;
  lines: AllocationLine[];
  /** Excedente que queda como saldo a favor. */
  credit: number;
  /** IBC y tasa que intervinieron: quedan bloqueados (`rate_usages`). */
  usage: RateUsage;
};

/**
 * Webhook de Wompi (`transaction.updated`). Devuelve el código HTTP:
 * - 400 si el cuerpo no es un evento; 401 si la firma no es válida (sin detalles).
 * - 200 para todo evento válido: aplicado, pendiente de aplicar (p. ej. falta
 *   el IBC: queda en Alertas de pagos para reprocesarlo), ya procesado o irrelevante.
 * - 503 si no se pudo consultar Wompi o falló la base, para que Wompi reintente.
 *
 * Una anulación (VOIDED) de un pago ya aplicado lo revierte con un ajuste.
 *
 * No confía solo en el evento: el estado, el monto y la referencia salen de la
 * API de Wompi. Idempotente por id de transacción (`payment_webhook_events`).
 */
export async function handleWompiWebhook(
  db: Db,
  rawBody: string,
  headerChecksum: string | null,
  deps: WebhookDeps,
): Promise<number> {
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return 400;
  }
  const parsed = wompiEventSchema.safeParse(json);
  if (!parsed.success) return 400;
  const event = parsed.data;
  if (!verifyEventChecksum(event, deps.eventsSecret, headerChecksum)) return 401;

  if (event.environment && event.environment !== EVENT_ENVIRONMENT[deps.environment]) {
    console.error(`[webhook] evento de otro ambiente (${event.environment}): se ignora`);
    return 200;
  }
  if (event.event !== "transaction.updated") return 200;
  const data = transactionEventDataSchema.safeParse(event.data);
  if (!data.success) {
    console.error("[webhook] transaction.updated sin datos de transacción: se ignora");
    return 200;
  }
  const { id: transactionId, reference: eventReference, status: eventStatus } = data.data.transaction;

  // Ya procesada: 200 de inmediato. Si volvió con otro estado, se alerta.
  const [processed] = await db
    .select({
      status: paymentWebhookEvents.status,
      outcome: paymentWebhookEvents.outcome,
      intentId: paymentWebhookEvents.intentId,
    })
    .from(paymentWebhookEvents)
    .where(and(eq(paymentWebhookEvents.provider, "wompi"), eq(paymentWebhookEvents.providerTransactionId, transactionId)));
  if (processed) {
    const status = eventStatus?.toLowerCase();
    if (!status || status === processed.status || !processed.intentId) return 200;
    if (status === "voided" && processed.status === "approved" && (processed.outcome === "applied" || processed.outcome === "unapplied")) {
      return handleVoidAfterApproval(db, transactionId, processed.outcome, deps);
    }
    await alertStatusChanged(db, processed.intentId, transactionId, processed.status, status);
    return 200;
  }

  let transaction: WompiTransaction | null;
  try {
    transaction = await deps.getTransaction(transactionId);
  } catch (error) {
    console.error(`[webhook] no se pudo consultar Wompi: ${safeErrorDetail(error)}`);
    return 503;
  }
  if (!transaction) {
    console.error(`[webhook] Wompi no conoce la transacción ${transactionId}: se ignora`);
    return 200;
  }
  if (transaction.status === "pending") {
    await markPendingTransaction(db, transaction);
    return 200;
  }

  try {
    await processFinalTransaction(
      db,
      transaction,
      eventReference ?? null,
      new Date(event.timestamp * 1000),
      deps.onPaymentApproved,
      deps.now?.() ?? new Date(),
    );
    return 200;
  } catch (error) {
    console.error(`[webhook] falló el procesamiento de ${transactionId}: ${safeErrorDetail(error)}`);
    return 503;
  }
}

/**
 * Wompi anuló una transacción que ya estaba aprobada. Se confirma en la API
 * (no se confía solo en el evento). Si el pago se había aplicado, se revierte;
 * si estaba pendiente de aplicar, el intento se cierra como anulado.
 */
async function handleVoidAfterApproval(
  db: Db,
  transactionId: string,
  outcome: "applied" | "unapplied",
  deps: WebhookDeps,
): Promise<number> {
  if (outcome === "applied" && (await isReversed(db, transactionId))) return 200;
  let transaction: WompiTransaction | null;
  try {
    transaction = await deps.getTransaction(transactionId);
  } catch (error) {
    console.error(`[webhook] no se pudo consultar Wompi: ${safeErrorDetail(error)}`);
    return 503;
  }
  if (transaction?.status !== "voided") {
    console.error(`[webhook] el evento anula ${transactionId}, pero Wompi no la informa anulada: se ignora`);
    return 200;
  }
  try {
    if (outcome === "applied") await reversePayment(db, transaction, deps.onCreditNoteRequested, deps.now?.() ?? new Date());
    else await voidUnappliedIntent(db, transaction);
    return 200;
  } catch (error) {
    console.error(`[webhook] falló la anulación de ${transactionId}: ${safeErrorDetail(error)}`);
    return 503;
  }
}

async function isReversed(db: Db, transactionId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: adjustments.id })
    .from(adjustments)
    .innerJoin(payments, and(eq(payments.projectId, adjustments.projectId), eq(payments.id, adjustments.paymentId)))
    .where(
      and(
        eq(adjustments.kind, "payment_reversal"),
        eq(payments.provider, "wompi"),
        eq(payments.providerTransactionId, transactionId),
      ),
    );
  return row !== undefined;
}

export type ReversalOutcome = "reversed" | "duplicate" | "no_payment";

/**
 * Revierte un pago aplicado que la pasarela anuló, en una sola transacción:
 * un ajuste inmutable `payment_reversal` enlazado al pago, con la mora, el
 * capital y el saldo a favor que deshace. El pago, su imputación y su
 * comprobante no se tocan; el saldo del lote deja de contarlo. Idempotente
 * por transacción (único parcial en `adjustments`). Alerta y `audit_log`.
 */
export async function reversePayment(
  db: Db,
  transaction: WompiTransaction,
  onCreditNoteRequested?: CreditNoteRequestedHook,
  now: Date = new Date(),
): Promise<ReversalOutcome> {
  // Se fija en cada intento de la transacción; se avisa solo después del commit.
  let requested: { projectId: string; requestId: string }[] = [];
  const outcome = await inTransaction(db, async (tx): Promise<ReversalOutcome> => {
    requested = [];
    // Lecturas con bloqueo antes de leer saldos: en REPEATABLE READ la instantánea se fija
    // en la primera lectura sin bloqueo. Una reversión repetida espera a la primera.
    const [payment] = await tx
      .select()
      .from(payments)
      .where(and(eq(payments.provider, "wompi"), eq(payments.providerTransactionId, transaction.id)))
      .for("update");
    if (!payment) return "no_payment";
    const scope = { projectId: payment.projectId, lotId: payment.lotId };
    await tx
      .select({ id: lots.id })
      .from(lots)
      .where(and(eq(lots.projectId, scope.projectId), eq(lots.id, scope.lotId)))
      .for("update");
    const [paidIntent] = await tx
      .select({ purpose: paymentIntents.purpose, reservationId: paymentIntents.reservationId })
      .from(paymentIntents)
      .where(and(eq(paymentIntents.projectId, scope.projectId), eq(paymentIntents.id, payment.intentId)));
    if (paidIntent?.purpose === "reservation" && paidIntent.reservationId) {
      const result = await reverseReservationPayment(tx, payment, paidIntent.reservationId, transaction, now);
      requested = result.requested;
      return result.outcome;
    }

    const [allocated] = await tx
      .select({ interest: sumInt(paymentAllocations.interest), capital: sumInt(paymentAllocations.capital) })
      .from(paymentAllocations)
      .where(and(eq(paymentAllocations.projectId, scope.projectId), eq(paymentAllocations.paymentId, payment.id)));
    const [credited] = await tx
      .select({ id: lotCredits.id, amount: lotCredits.amount })
      .from(lotCredits)
      .where(and(eq(lotCredits.projectId, scope.projectId), eq(lotCredits.paymentId, payment.id)));
    // Lo que la administración ya decidió sobre el saldo a favor del pago. Al revertirse el pago,
    // sus aplicaciones dejan de contar (las cuotas vuelven a deberlo); lo ya devuelto salió del
    // lote: no se inventa un cargo, se avisa en la alerta.
    const decided = credited
      ? await tx
          .select({ kind: lotCreditMovements.kind, total: sumInt(lotCreditMovements.amount) })
          .from(lotCreditMovements)
          .where(
            and(
              eq(lotCreditMovements.projectId, scope.projectId),
              eq(lotCreditMovements.lotCreditId, credited.id),
              movementNotCancelled,
            ),
          )
          .groupBy(lotCreditMovements.kind)
      : [];
    const creditApplied = decided.find((d) => d.kind === "application")?.total ?? 0;
    const creditRefunded = decided.find((d) => d.kind === "refund")?.total ?? 0;
    const reversedInterest = allocated?.interest ?? 0;
    const reversedCapital = allocated?.capital ?? 0;
    const reversedCredit = credited?.amount ?? 0;
    if (reversedInterest + reversedCapital + reversedCredit !== payment.amount) {
      throw new Error("La imputación del pago no suma su monto.");
    }

    // Id generado aquí: MariaDB no tiene `returning` en Drizzle. Un pago se revierte una sola vez.
    const adjustment = { id: crypto.randomUUID() };
    const reversed = await insertUnlessDuplicate("adjustments_payment_reversal_unique", () =>
      tx.insert(adjustments).values({
        id: adjustment.id,
        ...scope,
        kind: "payment_reversal",
        amount: payment.amount,
        reason: `Anulación en Wompi de la transacción ${transaction.id}`,
        paymentId: payment.id,
        reversedInterest,
        reversedCapital,
        reversedCredit,
      }),
    );
    if (!reversed) return "duplicate";

    // Nota crédito por lo facturado del pago: solo la solicitud; se crea aparte, cuando la factura esté aceptada.
    const requestId = await enqueueReversalCreditNote(tx, { ...scope, paymentId: payment.id, adjustmentId: adjustment.id });
    // Y la anulación de cada factura de aplicación del saldo a favor de sus rebajas (las cuotas vuelven a deberse).
    const applicationRequestIds = await enqueueApplicationReversalCreditNotes(tx, { ...scope, paymentId: payment.id });
    requested = [requestId, ...applicationRequestIds].map((id) => ({ projectId: scope.projectId, requestId: id }));

    const reason = [
      creditApplied > 0
        ? `Se dejaron de contar ${formatCOP(creditApplied)} del saldo a favor de este pago que estaban aplicados a cuotas: el lote vuelve a deberlos.`
        : null,
      creditRefunded > 0
        ? `Del saldo a favor de este pago ya se habían devuelto ${formatCOP(creditRefunded)} al residente: Kopro no lo cobra; revisa la devolución con el residente.`
        : null,
    ]
      .filter(Boolean)
      .join(" ");
    await tx.insert(paymentAlerts).values({
      ...scope,
      kind: "reversal",
      intentId: payment.intentId,
      paymentId: payment.id,
      providerTransactionId: transaction.id,
      amount: payment.amount,
      reason: reason || null,
    });
    await recordSystemAudit(tx, {
      projectId: scope.projectId,
      action: "payment.reversed",
      entityType: "payment",
      entityId: payment.id,
      before: { transactionStatus: "approved", amount: payment.amount },
      after: {
        transactionStatus: transaction.status,
        adjustmentId: adjustment.id,
        reversedInterest,
        reversedCapital,
        reversedCredit,
        creditApplied,
        creditRefunded,
      },
    });
    return "reversed";
  });
  if (outcome === "reversed") {
    for (const request of requested) await announceCreditNoteRequest(onCreditNoteRequested, request);
  }
  return outcome;
}

/**
 * Reversión del pago de una reserva, dentro de la transacción de `reversePayment`
 * (con el pago y el lote bloqueados). El ajuste `payment_reversal` lleva todo el
 * valor como reserva (no hay mora, capital ni saldo a favor que deshacer): no
 * nace ninguna deuda. Si la reserva aún no empieza, se cancela y libera el
 * horario. Si su devolución estaba pendiente, ya no hace falta; si ya se había
 * registrado, no se pide otra nota crédito y la alerta avisa del posible doble reembolso.
 */
async function reverseReservationPayment(
  tx: Db,
  payment: typeof payments.$inferSelect,
  reservationId: string,
  transaction: WompiTransaction,
  now: Date,
): Promise<{ outcome: ReversalOutcome; requested: { projectId: string; requestId: string }[] }> {
  const scope = { projectId: payment.projectId, lotId: payment.lotId };
  const adjustment = { id: crypto.randomUUID() };
  const reversed = await insertUnlessDuplicate("adjustments_payment_reversal_unique", () =>
    tx.insert(adjustments).values({
      id: adjustment.id,
      ...scope,
      kind: "payment_reversal",
      amount: payment.amount,
      reason: `Anulación en Wompi de la transacción ${transaction.id}`,
      paymentId: payment.id,
      reversedInterest: 0,
      reversedCapital: 0,
      reversedCredit: 0,
      reversedReservation: payment.amount,
    }),
  );
  if (!reversed) return { outcome: "duplicate", requested: [] };

  // Zona y reserva después del lote (el orden de los bloqueos); luego la devolución.
  const released = await releaseReversedReservation(tx, { ...scope, reservationId }, payment.id, now);
  const refund = await settleRefundOnReversal(tx, scope.projectId, payment.id, now);
  // Ya devuelto por la administración: la nota crédito de esa devolución acredita la factura; no se pide otra.
  const requested =
    refund === "done"
      ? []
      : [{ projectId: scope.projectId, requestId: await enqueueReversalCreditNote(tx, { ...scope, paymentId: payment.id, adjustmentId: adjustment.id }) }];

  const reason = [
    "Pago de una reserva.",
    released ? "La reserva se canceló y el horario quedó libre." : null,
    refund === "pending" ? "Su devolución pendiente ya no hace falta: el dinero volvió por la pasarela." : null,
    refund === "done"
      ? `La administración ya había registrado la devolución de ${formatCOP(payment.amount)}: el dinero pudo devolverse dos veces. Revísalo con el residente.`
      : null,
  ]
    .filter(Boolean)
    .join(" ");
  await tx.insert(paymentAlerts).values({
    ...scope,
    kind: "reversal",
    intentId: payment.intentId,
    paymentId: payment.id,
    providerTransactionId: transaction.id,
    amount: payment.amount,
    reason,
  });
  await recordSystemAudit(tx, {
    projectId: scope.projectId,
    action: "payment.reversed",
    entityType: "payment",
    entityId: payment.id,
    before: { transactionStatus: "approved", amount: payment.amount },
    after: {
      transactionStatus: transaction.status,
      adjustmentId: adjustment.id,
      purpose: "reservation",
      reservationId,
      reversedReservation: payment.amount,
      reservationReleased: released,
      refundBefore: refund,
      creditNoteRequested: requested.length > 0,
    },
  });
  return { outcome: "reversed", requested };
}

/** Anulada antes de aplicarse: el intento pendiente se cierra como anulado. */
async function voidUnappliedIntent(db: Db, transaction: WompiTransaction): Promise<void> {
  await inTransaction(db, async (tx) => {
    const [intent] = await tx
      .select()
      .from(paymentIntents)
      .where(and(eq(paymentIntents.providerTransactionId, transaction.id), eq(paymentIntents.status, "pending")))
      .for("update");
    if (intent) await closeIntent(tx, intent, transaction, null);
  });
}

/**
 * Una transacción aún pendiente se asocia al intento, si coincide: así el
 * checkout ya no lo reutiliza (Wompi no acepta repetir la referencia).
 */
async function markPendingTransaction(db: Db, transaction: WompiTransaction): Promise<void> {
  await db
    .update(paymentIntents)
    .set({ providerTransactionId: transaction.id, updatedAt: new Date() })
    .where(
      and(
        eq(paymentIntents.reference, transaction.reference),
        eq(paymentIntents.status, "pending"),
        isNull(paymentIntents.providerTransactionId),
        sql`${paymentIntents.amount} * 100 = ${transaction.amountInCents}`,
      ),
    );
}

/**
 * Procesa una transacción en estado final, en una sola transacción de base de
 * datos. Si quedó un pago aprobado, avisa a `onPaymentApproved` después de confirmarla.
 */
export async function processFinalTransaction(
  db: Db,
  transaction: WompiTransaction,
  eventReference: string | null,
  eventTime: Date,
  onPaymentApproved?: PaymentApprovedHook,
  now: Date = new Date(),
): Promise<WebhookOutcome> {
  let approved: { projectId: string; paymentId: string } | null = null;
  const result = await inTransaction(db, async (tx): Promise<WebhookOutcome> => {
    // La transacción puede repetirse (deadlock): solo cuenta el pago del intento que se confirma.
    approved = null;
    // Primero los bloqueos (intento, y en el plan proyecto, lote e IBC), después las lecturas
    // de saldos: en REPEATABLE READ la instantánea se fija en la primera lectura sin bloqueo.
    // Un evento repetido en paralelo espera aquí a que el primero termine.
    const intent = await findIntent(tx, eventReference ?? transaction.reference, transaction.reference);
    if (!intent) {
      const recorded = await insertUnlessDuplicate(WEBHOOK_EVENT_UNIQUE, () =>
        tx.insert(paymentWebhookEvents).values({
          provider: "wompi",
          providerTransactionId: transaction.id,
          status: transaction.status,
          outcome: "unknown_reference",
        }),
      );
      if (!recorded) return "duplicate";
      console.error(`[webhook] la transacción ${transaction.id} no es de ningún intento`);
      return "unknown_reference";
    }

    const mismatch =
      transaction.reference !== intent.reference ||
      (eventReference !== null && eventReference !== intent.reference) ||
      transaction.currency !== WOMPI_CURRENCY ||
      transaction.amountInCents !== copToCents(intent.amount);
    const closed =
      intent.status !== "pending" ||
      (intent.providerTransactionId !== null && intent.providerTransactionId !== transaction.id);
    const paidAt = transaction.finalizedAt ?? eventTime;
    const approvedNow = !mismatch && !closed && transaction.status === "approved";
    // El camino lo decide el propósito guardado en el intento, no lo que diga Wompi ni la referencia.
    const forReservation = intent.purpose === "reservation";
    // Un pago aprobado de cuotas se imputa antes de reclamar el evento (solo lecturas y
    // bloqueos del proyecto y del lote): si falta un parámetro de mora, queda
    // pendiente de aplicar en vez de fallar. El de una reserva no se imputa: solo bloquea
    // el proyecto (numeración de comprobantes) y el lote.
    const plan =
      approvedNow && !forReservation
        ? await planApprovedPayment(tx, { projectId: intent.projectId, lotId: intent.lotId }, intent.id, intent.amount, paidAt)
        : null;
    if (approvedNow && forReservation) await lockProjectAndLot(tx, { projectId: intent.projectId, lotId: intent.lotId });
    const outcome = mismatch
      ? "mismatch"
      : closed
        ? "intent_closed"
        : approvedNow && forReservation
          ? "applied"
          : plan === null
            ? "closed"
            : plan.ok
              ? "applied"
              : "unapplied";

    // Primera escritura: el único por transacción hace que un evento repetido, aun
    // en paralelo, no haga nada (solo ese choque; cualquier otro error se lanza).
    const claimed = await insertUnlessDuplicate(WEBHOOK_EVENT_UNIQUE, () =>
      tx.insert(paymentWebhookEvents).values({
        provider: "wompi",
        providerTransactionId: transaction.id,
        projectId: intent.projectId,
        intentId: intent.id,
        status: transaction.status,
        outcome,
        eventAt: eventTime,
      }),
    );
    if (!claimed) return "duplicate";

    if (outcome === "mismatch") await recordMismatch(tx, intent, transaction, closed);
    else if (outcome === "intent_closed") await recordClosedIntent(tx, intent, transaction);
    else if (outcome === "closed") await closeIntent(tx, intent, transaction, null);
    else if (approvedNow && forReservation) {
      const { paymentId } = await writeReservationPayment(tx, intent, transaction, paidAt, now);
      approved = { projectId: intent.projectId, paymentId };
    } else if (plan?.ok) {
      const { paymentId } = await writeApprovedPayment(tx, intent, transaction, paidAt, plan.plan, null);
      approved = { projectId: intent.projectId, paymentId };
    } else if (plan) await recordUnapplied(tx, intent, transaction, plan.reason);
    return outcome;
  });
  await announceApprovedPayment(onPaymentApproved, approved);
  return result;
}

/** Una transacción de la pasarela se procesa una sola vez. */
const WEBHOOK_EVENT_UNIQUE = "payment_webhook_events_provider_tx_unique";
/** Una alerta por tipo y transacción. */
const ALERT_TX_UNIQUE = "payment_alerts_kind_tx_unique";

/** El intento de la referencia, bloqueado (`for update`): dos eventos del mismo pago no se cruzan. */
async function findIntent(db: Db, reference: string, apiReference: string): Promise<Intent | null> {
  const [byEvent] = await db.select().from(paymentIntents).where(eq(paymentIntents.reference, reference)).for("update");
  if (byEvent || reference === apiReference) return byEvent ?? null;
  const [byApi] = await db.select().from(paymentIntents).where(eq(paymentIntents.reference, apiReference)).for("update");
  return byApi ?? null;
}

/** Pesos enteros de un monto en centavos, o null si no es exacto. */
const centsToWholePesos = (cents: number) => (cents % 100 === 0 ? cents / 100 : null);

async function recordMismatch(db: Db, intent: Intent, transaction: WompiTransaction, closed: boolean): Promise<void> {
  if (!closed) {
    await db
      .update(paymentIntents)
      .set({ status: "mismatch", providerTransactionId: transaction.id, finalizedAt: new Date(), updatedAt: new Date() })
      .where(eq(paymentIntents.id, intent.id));
  }
  const received = transaction.currency === WOMPI_CURRENCY ? centsToWholePesos(transaction.amountInCents) : null;
  await insertUnlessDuplicate(ALERT_TX_UNIQUE, () =>
    db.insert(paymentAlerts).values({
      projectId: intent.projectId,
      lotId: intent.lotId,
      kind: "mismatch",
      intentId: intent.id,
      providerTransactionId: transaction.id,
      amount: received,
      expectedAmount: intent.amount,
    }),
  );
  await recordSystemAudit(db, {
    projectId: intent.projectId,
    action: "payment_intent.mismatch",
    entityType: "payment_intent",
    entityId: intent.id,
    before: { status: intent.status },
    after: {
      status: closed ? intent.status : "mismatch",
      transactionId: transaction.id,
      transactionStatus: transaction.status,
      expected: { reference: intent.reference, amountInCents: copToCents(intent.amount), currency: WOMPI_CURRENCY },
      received: { reference: transaction.reference, amountInCents: transaction.amountInCents, currency: transaction.currency },
    },
  });
}

/** El intento ya estaba cerrado. Si llegó dinero, la administración debe revisarlo. */
async function recordClosedIntent(db: Db, intent: Intent, transaction: WompiTransaction): Promise<void> {
  if (transaction.status !== "approved") return;
  await insertUnlessDuplicate(ALERT_TX_UNIQUE, () =>
    db.insert(paymentAlerts).values({
      projectId: intent.projectId,
      lotId: intent.lotId,
      kind: "intent_closed",
      intentId: intent.id,
      providerTransactionId: transaction.id,
      amount: intent.amount,
    }),
  );
  await recordSystemAudit(db, {
    projectId: intent.projectId,
    action: "payment_intent.approved_after_close",
    entityType: "payment_intent",
    entityId: intent.id,
    after: { status: intent.status, transactionId: transaction.id, transactionStatus: transaction.status, amount: intent.amount },
  });
}

/** Rechazada, anulada o con error: el intento se cierra y no se reutiliza. */
export async function closeIntent(db: Db, intent: Intent, transaction: WompiTransaction, actor: Actor): Promise<void> {
  const now = new Date();
  await db
    .update(paymentIntents)
    .set({ status: transaction.status, providerTransactionId: transaction.id, finalizedAt: now, updatedAt: now })
    .where(eq(paymentIntents.id, intent.id));
  await audit(db, actor, {
    projectId: intent.projectId,
    action: "payment_intent.closed",
    entityType: "payment_intent",
    entityId: intent.id,
    before: { status: "pending" },
    after: { status: transaction.status, transactionId: transaction.id },
  });
}

/** Bloquea el proyecto (numeración de comprobantes) y luego el lote (sus pagos). */
async function lockProjectAndLot(db: Db, scope: { projectId: string; lotId: string }): Promise<void> {
  await db.select({ id: projects.id }).from(projects).where(eq(projects.id, scope.projectId)).for("update");
  await db
    .select({ id: lots.id })
    .from(lots)
    .where(and(eq(lots.projectId, scope.projectId), eq(lots.id, scope.lotId)))
    .for("update");
}

/**
 * Imputa un pago aprobado con la fecha real (mora y capital por cuota, de la
 * más antigua) sin escribir nada. Solo a las cuotas que se cobran ese día y a
 * las que preveía el intento (`intentId`); lo que sobra queda a favor. Bloquea el proyecto (numeración de
 * comprobantes), el lote (sus pagos) y los IBC (para que una corrección no se
 * cruce con este cálculo). Si falta un parámetro de mora, devuelve el motivo.
 */
export async function planApprovedPayment(
  db: Db,
  scope: { projectId: string; lotId: string },
  intentId: string,
  amount: number,
  paidAt: Date,
): Promise<{ ok: true; plan: PaymentPlan } | { ok: false; reason: string }> {
  // Bloqueos antes de leer el saldo (en REPEATABLE READ, la instantánea se fija en la primera
  // lectura sin bloqueo: así ve lo que dejó el pago o ajuste anterior del lote).
  await lockProjectAndLot(db, scope);
  // Compartido: los pagos de distintos proyectos no se esperan entre sí; una corrección del IBC sí
  // espera. MariaDB no admite `for share` (lo que genera Drizzle): `lock in share mode`.
  await db.execute(sql`select ${ibcRates.month} from ${ibcRates} lock in share mode`);

  const ledger = await loadLotLedger(db, scope);
  const credits = await loadLotCredits(db, scope);
  const terms = await loadInterestTerms(db, scope.projectId);
  const planned = await db
    .select({ feeId: paymentIntentAllocations.feeId })
    .from(paymentIntentAllocations)
    .where(and(eq(paymentIntentAllocations.projectId, scope.projectId), eq(paymentIntentAllocations.intentId, intentId)));
  const payDay = toBogotaDay(paidAt);
  // Si ya hay pagos con fecha posterior (eventos fuera de orden), se liquida a esa fecha.
  const asOf = [payDay, ...ledger.flatMap((f) => f.payments.map((p) => p.date)), ...credits.map((c) => c.date)].reduce(
    (a, b) => (b > a ? b : a),
  );
  const usage = newRateUsage();
  try {
    // Solo a lo que el residente pagó: las cuotas que se cobran ese día (`residentView`, la misma
    // regla de `toResidentBalance`) y las que preveía su intento (p. ej. la que adelantó). El resto
    // es saldo a favor: nunca paga solo cuotas que aún no se cobran.
    const statement = lotStatement(ledger, asOf, { ...terms, usage }, credits);
    const payable = new Set([
      ...residentView(statement.fees, asOf, terms.visibilityDays).fees.map((f) => f.feeId),
      ...planned.map((p) => p.feeId),
    ]);
    const allocation = allocatePayment(amount, statement.fees.filter((f) => payable.has(f.feeId)));
    return {
      ok: true,
      plan: {
        asOf,
        lines: allocation.lines.filter((l) => l.interestPaid + l.capitalPaid > 0),
        credit: allocation.unapplied,
        usage,
      },
    };
  } catch (error) {
    if (error instanceof MissingIbcError || error instanceof LateInterestConfigError) {
      return { ok: false, reason: error.message };
    }
    throw error;
  }
}

/**
 * Escribe un pago aprobado de cuotas, todo o nada, dentro de la transacción del
 * llamador (que antes llamó a `planApprovedPayment`): lo común de todo pago
 * (`writePayment`) más su imputación, el saldo a favor si sobra y los
 * parámetros de mora usados. Se acepta aunque el intento ya haya vencido: el dinero llegó.
 */
export async function writeApprovedPayment(
  db: Db,
  intent: Intent,
  transaction: WompiTransaction,
  paidAt: Date,
  plan: PaymentPlan,
  actor: Actor,
): Promise<{ paymentId: string; receiptNumber: number }> {
  const scope = { projectId: intent.projectId, lotId: intent.lotId };
  const { asOf, lines, credit } = plan;
  return writePayment(db, intent, transaction, paidAt, actor, async (paymentId) => {
    if (lines.length > 0) {
      await db.insert(paymentAllocations).values(
        lines.map((l) => ({ ...scope, paymentId, feeId: l.feeId, interest: l.interestPaid, capital: l.capitalPaid })),
      );
    }

    const usages = [
      ...[...plan.usage.ibcMonths].map((month) => ({ kind: "ibc" as const, month: `${month}-01` })),
      ...(plan.usage.feeDays ? [{ kind: "fee_days" as const, month: LATE_RATE_USAGE_MONTH }] : []),
    ];
    if (usages.length > 0) {
      await db
        .insert(rateUsages)
        .values(usages.map((u) => ({ ...u, projectId: scope.projectId, paymentId, usedUntil: asOf })));
    }

    if (credit > 0) {
      const created = { id: crypto.randomUUID() };
      await db.insert(lotCredits).values({ ...created, ...scope, paymentId, amount: credit, creditedAt: paidAt });
      await db.insert(paymentAlerts).values({
        ...scope,
        kind: "credit",
        intentId: intent.id,
        paymentId,
        providerTransactionId: transaction.id,
        amount: credit,
      });
      await audit(db, actor, {
        projectId: scope.projectId,
        action: "lot_credit.created",
        entityType: "lot_credit",
        entityId: created.id,
        after: { lotId: scope.lotId, paymentId, amount: credit, creditedAt: paidAt.toISOString() },
      });
    }
    return {
      settledAsOf: asOf,
      allocation: lines.map((l) => ({ feeId: l.feeId, period: l.period, interest: l.interestPaid, capital: l.capitalPaid })),
      credit,
      ratesUsed: usages.map((u) => (u.kind === "ibc" ? `ibc:${u.month.slice(0, 7)}` : u.kind)),
    };
  });
}

/**
 * Escribe el pago aprobado de una reserva, todo o nada, dentro de la
 * transacción del llamador (con el intento, el proyecto y el lote bloqueados):
 * lo común de todo pago (`writePayment`) y, con la zona y la reserva
 * bloqueadas, la confirmación de la reserva o su devolución pendiente. Sin
 * imputación, sin saldo a favor y sin IBC: nunca toca las cuotas del lote.
 */
async function writeReservationPayment(
  db: Db,
  intent: Intent,
  transaction: WompiTransaction,
  paidAt: Date,
  now: Date,
): Promise<{ paymentId: string; receiptNumber: number }> {
  const reservationId = intent.reservationId;
  if (!reservationId) throw new Error("El intento de reserva no tiene reserva.");
  return writePayment(db, intent, transaction, paidAt, null, async (paymentId) => {
    const payment = {
      id: paymentId,
      intentId: intent.id,
      providerTransactionId: transaction.id,
      amount: intent.amount,
      paidAt,
    };
    const scope = { projectId: intent.projectId, lotId: intent.lotId, reservationId };
    const reservation = await settleReservationPayment(db, scope, payment, now);
    return { purpose: "reservation", reservationId, reservation };
  });
}

/**
 * Lo común de todo pago aprobado, dentro de la transacción del llamador (con el
 * proyecto y el lote ya bloqueados): cierra el intento, crea el pago, deja que
 * `apply` escriba lo propio de su propósito, numera el comprobante con el
 * consecutivo del proyecto, deja la solicitud de factura y registra el pago en
 * `audit_log` (con lo que devuelva `apply`).
 */
async function writePayment(
  db: Db,
  intent: Intent,
  transaction: WompiTransaction,
  paidAt: Date,
  actor: Actor,
  apply: (paymentId: string) => Promise<Record<string, unknown>>,
): Promise<{ paymentId: string; receiptNumber: number }> {
  const scope = { projectId: intent.projectId, lotId: intent.lotId };

  const now = new Date();
  await db
    .update(paymentIntents)
    .set({ status: "approved", providerTransactionId: transaction.id, finalizedAt: now, updatedAt: now })
    .where(eq(paymentIntents.id, intent.id));

  // Ids generados aquí: MariaDB no tiene `returning` en Drizzle.
  const payment = { id: crypto.randomUUID() };
  await db.insert(payments).values({
    id: payment.id,
    ...scope,
    intentId: intent.id,
    provider: "wompi",
    providerTransactionId: transaction.id,
    paymentMethod: transaction.paymentMethodType ?? "DESCONOCIDO",
    amount: intent.amount,
    paidAt,
  });

  const details = await apply(payment.id);

  const [last] = await db
    .select({ number: max(receipts.number) })
    .from(receipts)
    .where(eq(receipts.projectId, scope.projectId));
  const receiptNumber = (last?.number ?? 0) + 1;
  // La manzana y el lote de hoy quedan en el comprobante (el lote ya está bloqueado).
  const [lot] = await db
    .select({ blockNumber: lots.blockNumber, lotNumber: lots.lotNumber })
    .from(lots)
    .where(and(eq(lots.projectId, scope.projectId), eq(lots.id, scope.lotId)))
    .for("update");
  if (!lot) throw new Error("El lote del pago no existe en su proyecto.");
  await db.insert(receipts).values({
    projectId: scope.projectId,
    paymentId: payment.id,
    number: receiptNumber,
    blockNumber: lot.blockNumber,
    lotNumber: lot.lotNumber,
  });

  // Factura electrónica del pago: aquí solo la solicitud pendiente (sin numeración ni
  // validación fiscal); se crea aparte, así un fallo de facturación nunca toca el pago.
  await enqueueInvoiceRequest(db, { ...scope, paymentId: payment.id });

  await audit(db, actor, {
    projectId: scope.projectId,
    action: "payment.approved",
    entityType: "payment",
    entityId: payment.id,
    after: {
      lotId: scope.lotId,
      intentId: intent.id,
      reference: intent.reference,
      transactionId: transaction.id,
      paymentMethod: transaction.paymentMethodType,
      amount: intent.amount,
      paidAt: paidAt.toISOString(),
      intentExpired: intent.expiresAt <= paidAt,
      ...details,
      receiptNumber,
    },
  });
  return { paymentId: payment.id, receiptNumber };
}

/** Mes ficticio con que `rate_usages` registra el uso de los días del proyecto (y, histórico, de su tasa). */
export const LATE_RATE_USAGE_MONTH = "1900-01-01";

/**
 * Pago aprobado que no se pudo aplicar (falta el IBC de un mes): el
 * intento queda pendiente con su transacción, y la alerta, con el motivo, para
 * reprocesarlo desde el panel. Va en la misma transacción que el evento.
 */
async function recordUnapplied(db: Db, intent: Intent, transaction: WompiTransaction, reason: string): Promise<void> {
  console.error(`[webhook] pago aprobado pendiente de aplicar (${intent.reference}): ${reason}`);
  await db
    .update(paymentIntents)
    .set({ providerTransactionId: transaction.id, updatedAt: new Date() })
    .where(eq(paymentIntents.id, intent.id));
  await insertUnlessDuplicate(ALERT_TX_UNIQUE, () =>
    db.insert(paymentAlerts).values({
      projectId: intent.projectId,
      lotId: intent.lotId,
      kind: "unprocessable",
      intentId: intent.id,
      providerTransactionId: transaction.id,
      amount: intent.amount,
      reason,
    }),
  );
  await recordSystemAudit(db, {
    projectId: intent.projectId,
    action: "payment.unapplied",
    entityType: "payment_intent",
    entityId: intent.id,
    after: { transactionId: transaction.id, amount: intent.amount, reason },
  });
}

async function alertStatusChanged(db: Db, intentId: string, transactionId: string, from: string, to: string) {
  await inTransaction(db, async (tx) => {
    const [intent] = await tx
      .select({ projectId: paymentIntents.projectId, lotId: paymentIntents.lotId })
      .from(paymentIntents)
      .where(eq(paymentIntents.id, intentId));
    if (!intent) return;
    const created = await insertUnlessDuplicate(ALERT_TX_UNIQUE, () =>
      tx
        .insert(paymentAlerts)
        .values({ ...intent, kind: "status_changed", intentId, providerTransactionId: transactionId }),
    );
    if (!created) return;
    await recordSystemAudit(tx, {
      projectId: intent.projectId,
      action: "payment.status_changed",
      entityType: "payment_intent",
      entityId: intentId,
      before: { transactionStatus: from },
      after: { transactionStatus: to, transactionId },
    });
  });
}
