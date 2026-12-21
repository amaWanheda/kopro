import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgEnum,
  primaryKey,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { authUsers } from "drizzle-orm/supabase";

import { MAX_COP_FOR_CENTS } from "../../lib/money";

import { adjustments } from "./adjustments";
import { fees } from "./fees";
import { residents } from "./residents";
import { lots } from "./lots";

export const paymentProvider = pgEnum("payment_provider", ["wompi"]);

/**
 * Estados de una transacción de Wompi (`PENDING`, `APPROVED`, ...), en
 * minúsculas, más `mismatch`: Wompi informó un monto, moneda o referencia que
 * no coincide con el intento, y no se aplicó nada (lo revisa la administración).
 */
export const PAYMENT_INTENT_STATUSES = ["pending", "approved", "declined", "voided", "error", "mismatch"] as const;
export const paymentIntentStatus = pgEnum("payment_intent_status", PAYMENT_INTENT_STATUSES);


/**
 * Intento de pago iniciado desde el portal. NO es un pago: el pago inmutable
 * (`payments`) solo se crea cuando la pasarela lo aprueba. Lo único que cambia
 * es el estado, una sola vez de `pending` a un estado final (trigger
 * `payment_intents_guard`); nunca se borra.
 */
export const paymentIntents = pgTable(
  "payment_intents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    residentId: uuid("resident_id").notNull(),
    provider: paymentProvider("provider").notNull(),
    /** Referencia que enviamos a la pasarela. Única en todo el sistema. */
    reference: text("reference").notNull().unique(),
    /** Pesos COP enteros. A Wompi se envía en centavos (`copToCents`). */
    amount: bigint("amount", { mode: "number" }).notNull(),
    status: paymentIntentStatus("status").notNull().default("pending"),
    /** Id de la transacción en Wompi. */
    providerTransactionId: text("provider_transaction_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * Hasta cuándo Wompi deja iniciar el pago (`expiration-time` del checkout,
     * incluido en la firma). Después, el intento queda vencido sin cambiar de
     * estado: el webhook aún puede finalizar un pago iniciado antes.
     */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Cuándo llegó a su estado final (approved, declined, voided o error). */
    finalizedAt: timestamp("finalized_at", { withTimezone: true }),
  },
  (t) => [
    unique("payment_intents_project_id_unique").on(t.projectId, t.id),
    unique("payment_intents_project_lot_id_unique").on(t.projectId, t.lotId, t.id),
    unique("payment_intents_provider_tx_unique").on(t.provider, t.providerTransactionId),
    foreignKey({
      name: "payment_intents_lot_fk",
      columns: [t.projectId, t.lotId],
      foreignColumns: [lots.projectId, lots.id],
    }),
    foreignKey({
      name: "payment_intents_resident_fk",
      columns: [t.projectId, t.residentId],
      foreignColumns: [residents.projectId, residents.id],
    }),
    check("payment_intents_amount_positive", sql`${t.amount} > 0`),
    // En centavos (× 100) debe seguir siendo un entero seguro de JavaScript.
    check("payment_intents_amount_max", sql`${t.amount} <= ${sql.raw(String(MAX_COP_FOR_CENTS))}`),
    check("payment_intents_reference_format", sql`${t.reference} ~ '^[A-Za-z0-9_-]{1,255}$'`),
    check(
      "payment_intents_approved_has_tx",
      sql`${t.status} <> 'approved' or ${t.providerTransactionId} is not null`,
    ),
    check(
      "payment_intents_finalized_consistent",
      sql`(${t.status} = 'pending') = (${t.finalizedAt} is null)`,
    ),
    check("payment_intents_expires_after_created", sql`${t.expiresAt} > ${t.createdAt}`),
    index("payment_intents_project_created_idx").on(t.projectId, t.createdAt),
    index("payment_intents_lot_pending_idx")
      .on(t.projectId, t.lotId, t.residentId, t.expiresAt)
      .where(sql`${t.status} = 'pending'`),
  ],
).enableRLS();

/**
 * Imputación PREVISTA de un intento: cuánto iría a intereses y a capital de
 * cada cuota, calculado al crear el intento. Inmutable. Es solo una previsión:
 * el webhook recalcula con la fecha real del pago y guarda `payment_allocations`.
 */
export const paymentIntentAllocations = pgTable(
  "payment_intent_allocations",
  {
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    intentId: uuid("intent_id").notNull(),
    feeId: uuid("fee_id").notNull(),
    /** Pesos COP enteros. */
    interest: bigint("interest", { mode: "number" }).notNull(),
    capital: bigint("capital", { mode: "number" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.intentId, t.feeId] }),
    foreignKey({
      name: "payment_intent_allocations_intent_fk",
      columns: [t.projectId, t.lotId, t.intentId],
      foreignColumns: [paymentIntents.projectId, paymentIntents.lotId, paymentIntents.id],
    }),
    foreignKey({
      name: "payment_intent_allocations_fee_fk",
      columns: [t.projectId, t.lotId, t.feeId],
      foreignColumns: [fees.projectId, fees.lotId, fees.id],
    }),
    check(
      "payment_intent_allocations_amounts",
      sql`${t.interest} >= 0 and ${t.capital} >= 0 and ${t.interest} + ${t.capital} > 0`,
    ),
    index("payment_intent_allocations_fee_idx").on(t.feeId),
  ],
).enableRLS();

/**
 * Pago aprobado. Inmutable. Se inserta en la misma transacción que la
 * actualización del saldo y el comprobante. La unicidad por transacción
 * de la pasarela hace idempotente el webhook.
 */
export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    intentId: uuid("intent_id").notNull().unique(),
    provider: paymentProvider("provider").notNull(),
    providerTransactionId: text("provider_transaction_id").notNull(),
    /** Medio de pago reportado por la pasarela, p. ej. `PSE`. */
    paymentMethod: text("payment_method").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("payments_provider_tx_unique").on(t.provider, t.providerTransactionId),
    unique("payments_project_id_unique").on(t.projectId, t.id),
    unique("payments_project_lot_id_unique").on(t.projectId, t.lotId, t.id),
    foreignKey({
      name: "payments_lot_fk",
      columns: [t.projectId, t.lotId],
      foreignColumns: [lots.projectId, lots.id],
    }),
    foreignKey({
      name: "payments_intent_fk",
      columns: [t.projectId, t.intentId],
      foreignColumns: [paymentIntents.projectId, paymentIntents.id],
    }),
    check("payments_amount_positive", sql`${t.amount} > 0`),
    index("payments_project_paid_idx").on(t.projectId, t.paidAt),
    index("payments_lot_idx").on(t.lotId),
  ],
).enableRLS();

/**
 * Imputación REAL de un pago registrado: intereses y capital por cuota, con la
 * fecha real del pago. La escribe el webhook en la misma transacción del pago.
 * Inmutable. Es la fuente de "lo pagado" para el saldo y la mora.
 */
export const paymentAllocations = pgTable(
  "payment_allocations",
  {
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    paymentId: uuid("payment_id").notNull(),
    feeId: uuid("fee_id").notNull(),
    /** Pesos COP enteros. */
    interest: bigint("interest", { mode: "number" }).notNull(),
    capital: bigint("capital", { mode: "number" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.paymentId, t.feeId] }),
    foreignKey({
      name: "payment_allocations_payment_fk",
      columns: [t.projectId, t.lotId, t.paymentId],
      foreignColumns: [payments.projectId, payments.lotId, payments.id],
    }),
    foreignKey({
      name: "payment_allocations_fee_fk",
      columns: [t.projectId, t.lotId, t.feeId],
      foreignColumns: [fees.projectId, fees.lotId, fees.id],
    }),
    check(
      "payment_allocations_amounts",
      sql`${t.interest} >= 0 and ${t.capital} >= 0 and ${t.interest} + ${t.capital} > 0`,
    ),
    index("payment_allocations_fee_idx").on(t.feeId),
  ],
).enableRLS();

/** Comprobante de pago. Uno por pago, con consecutivo por proyecto. Inmutable. */
export const receipts = pgTable(
  "receipts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").notNull(),
    paymentId: uuid("payment_id").notNull().unique(),
    number: integer("number").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("receipts_project_number_unique").on(t.projectId, t.number),
    foreignKey({
      name: "receipts_payment_fk",
      columns: [t.projectId, t.paymentId],
      foreignColumns: [payments.projectId, payments.id],
    }),
    check("receipts_number_positive", sql`${t.number} > 0`),
  ],
).enableRLS();

/**
 * Saldo a favor de un lote. Sale de un pago que superó el saldo (`payment_id`)
 * o de un ajuste manual negativo que dejó capital o mora ya pagados de una cuota
 * por encima de lo recalculado desde el origen (`adjustment_id`): exactamente
 * uno de los dos. El de un ajuste guarda cuánto devuelve de capital y de mora.
 * Inmutable. No se imputa aquí: el cálculo del saldo lo aplica desde
 * `credited_at` con la imputación global (primero la mora de todas las cuotas,
 * de la más antigua a la más nueva; luego el capital en el mismo orden).
 */
export const lotCredits = pgTable(
  "lot_credits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    /** El pago que dejó el excedente. Uno por pago. */
    paymentId: uuid("payment_id").unique(),
    /** El ajuste manual que dejó mora pagada de más. Uno por ajuste. */
    adjustmentId: uuid("adjustment_id").unique(),
    /** Pesos COP enteros. */
    amount: bigint("amount", { mode: "number" }).notNull(),
    /** Solo en los de un ajuste: capital y mora pagados de más que devuelve (suman `amount`). */
    refundedCapital: bigint("refunded_capital", { mode: "number" }),
    refundedInterest: bigint("refunded_interest", { mode: "number" }),
    /** Fecha del pago o del ajuste: desde ahí está disponible. */
    creditedAt: timestamp("credited_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "lot_credits_payment_fk",
      columns: [t.projectId, t.lotId, t.paymentId],
      foreignColumns: [payments.projectId, payments.lotId, payments.id],
    }),
    foreignKey({
      name: "lot_credits_adjustment_fk",
      columns: [t.projectId, t.lotId, t.adjustmentId],
      foreignColumns: [adjustments.projectId, adjustments.lotId, adjustments.id],
    }),
    check("lot_credits_amount_positive", sql`${t.amount} > 0`),
    check("lot_credits_one_source", sql`num_nonnulls(${t.paymentId}, ${t.adjustmentId}) = 1`),
    check(
      "lot_credits_refund_breakdown",
      sql`case when ${t.adjustmentId} is null then ${t.refundedCapital} is null and ${t.refundedInterest} is null
        else ${t.refundedCapital} is not null and ${t.refundedInterest} is not null
          and ${t.refundedCapital} >= 0 and ${t.refundedInterest} >= 0
          and ${t.refundedCapital} + ${t.refundedInterest} = ${t.amount} end`,
    ),
    index("lot_credits_lot_idx").on(t.projectId, t.lotId),
  ],
).enableRLS();

export const webhookEventOutcome = pgEnum("webhook_event_outcome", [
  /** Pago aprobado y aplicado. */
  "applied",
  /** Intento cerrado como rechazado, anulado o con error. */
  "closed",
  /** Monto, moneda o referencia no coinciden: no se aplicó nada. */
  "mismatch",
  /** El intento ya estaba cerrado: se alertó a la administración si había dinero. */
  "intent_closed",
  /** La referencia no es de ningún intento. */
  "unknown_reference",
  /** Aprobado pero sin aplicar (p. ej. falta el IBC): se reprocesa desde el panel. */
  "unapplied",
]);

/**
 * Transacciones de la pasarela ya procesadas por el webhook, con su estado
 * final. Una por transacción: el mismo evento dos veces no hace nada la
 * segunda. Inmutable. `project_id` es null si la referencia no era nuestra.
 */
export const paymentWebhookEvents = pgTable(
  "payment_webhook_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: paymentProvider("provider").notNull(),
    providerTransactionId: text("provider_transaction_id").notNull(),
    projectId: uuid("project_id"),
    intentId: uuid("intent_id"),
    /** Estado final que confirmó la API de la pasarela. */
    status: paymentIntentStatus("status").notNull(),
    outcome: webhookEventOutcome("outcome").notNull(),
    /** `timestamp` firmado del evento: fecha del pago si Wompi no informa `finalized_at`. */
    eventAt: timestamp("event_at", { withTimezone: true }),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("payment_webhook_events_provider_tx_unique").on(t.provider, t.providerTransactionId),
    foreignKey({
      name: "payment_webhook_events_intent_fk",
      columns: [t.projectId, t.intentId],
      foreignColumns: [paymentIntents.projectId, paymentIntents.id],
    }),
    check(
      "payment_webhook_events_project_known",
      sql`(${t.projectId} is null) = (${t.outcome} = 'unknown_reference') and (${t.projectId} is null) = (${t.intentId} is null)`,
    ),
    check("payment_webhook_events_final_status", sql`${t.status} <> 'pending'`),
  ],
).enableRLS();

export const PAYMENT_ALERT_KINDS = [
  /** Un pago o un ajuste (mora pagada de más) dejó saldo a favor. */
  "credit",
  /** Monto, moneda o referencia de la transacción no coinciden con el intento. */
  "mismatch",
  /** Pago aprobado para un intento ya cerrado: el dinero llegó, pero no se aplicó. */
  "intent_closed",
  /** Una transacción ya procesada volvió con otro estado (p. ej. anulada después de aprobada). */
  "status_changed",
  /** Pago aprobado pendiente de aplicar (p. ej. falta el IBC de un mes): se reprocesa. */
  "unprocessable",
  /** La pasarela anuló un pago ya aplicado: se revirtió con un ajuste. */
  "reversal",
  /** Un residente no pudo pagar porque falta un parámetro de mora (IBC o tasa). */
  "missing_parameter",
] as const;
export const paymentAlertKind = pgEnum("payment_alert_kind", PAYMENT_ALERT_KINDS);

/**
 * Alertas de pagos para la administración. Solo cambia una vez: cuando alguien
 * la marca como revisada (trigger `payment_alerts_guard`). Nunca se borra.
 * Sin datos personales.
 */
export const paymentAlerts = pgTable(
  "payment_alerts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    kind: paymentAlertKind("kind").notNull(),
    intentId: uuid("intent_id"),
    paymentId: uuid("payment_id"),
    /** Ajuste que dejó saldo a favor (alertas `credit` de un ajuste). */
    adjustmentId: uuid("adjustment_id"),
    /** Null en alertas que no son de una transacción (`missing_parameter`, saldo a favor de un ajuste). */
    providerTransactionId: text("provider_transaction_id"),
    /** Motivo legible para la administración, sin datos personales. */
    reason: text("reason"),
    /** Evita repetir alertas abiertas sin transacción (p. ej. `proyecto:motivo`). */
    dedupeKey: text("dedupe_key"),
    /** Pesos: el saldo a favor, o lo que informó la pasarela. */
    amount: bigint("amount", { mode: "number" }),
    /** Pesos que esperábamos (en inconsistencias de monto). */
    expectedAmount: bigint("expected_amount", { mode: "number" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewedBy: uuid("reviewed_by").references(() => authUsers.id),
  },
  (t) => [
    unique("payment_alerts_kind_tx_unique").on(t.kind, t.providerTransactionId),
    foreignKey({
      name: "payment_alerts_lot_fk",
      columns: [t.projectId, t.lotId],
      foreignColumns: [lots.projectId, lots.id],
    }),
    foreignKey({
      name: "payment_alerts_intent_fk",
      columns: [t.projectId, t.lotId, t.intentId],
      foreignColumns: [paymentIntents.projectId, paymentIntents.lotId, paymentIntents.id],
    }),
    foreignKey({
      name: "payment_alerts_payment_fk",
      columns: [t.projectId, t.lotId, t.paymentId],
      foreignColumns: [payments.projectId, payments.lotId, payments.id],
    }),
    foreignKey({
      name: "payment_alerts_adjustment_fk",
      columns: [t.projectId, t.lotId, t.adjustmentId],
      foreignColumns: [adjustments.projectId, adjustments.lotId, adjustments.id],
    }),
    check("payment_alerts_reviewed_consistent", sql`(${t.reviewedAt} is null) = (${t.reviewedBy} is null)`),
    // De qué trata: una transacción, un motivo sin transacción (dedupe) o un ajuste. Exactamente uno.
    check(
      "payment_alerts_subject",
      sql`num_nonnulls(${t.providerTransactionId}, ${t.dedupeKey}, ${t.adjustmentId}) = 1`,
    ),
    check(
      "payment_alerts_adjustment_kind",
      sql`${t.adjustmentId} is null or ${t.kind} = 'credit'`,
    ),
    uniqueIndex("payment_alerts_adjustment_unique").on(t.adjustmentId).where(sql`${t.adjustmentId} is not null`),
    uniqueIndex("payment_alerts_open_dedupe_unique")
      .on(t.dedupeKey)
      .where(sql`${t.reviewedAt} is null and ${t.dedupeKey} is not null`),
    index("payment_alerts_open_idx").on(t.projectId).where(sql`${t.reviewedAt} is null`),
  ],
).enableRLS();
