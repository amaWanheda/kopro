import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  date,
  foreignKey,
  index,
  int,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  text,
  tinyint,
  unique,
  varchar,
} from "drizzle-orm/mysql-core";

import { MAX_COP_FOR_CENTS } from "../../lib/money";
import { REFUND_METHODS } from "../../lib/validation/lot-credits";

import { adjustments } from "./adjustments";
import { id, utcDatetime, utcNow, uuid } from "./columns";
import { fees } from "./fees";
import { lots } from "./lots";
import { reservations } from "./reservations";
import { residents } from "./residents";
import { users } from "./users";

export const PAYMENT_PROVIDERS = ["wompi"] as const;

/**
 * Estados de una transacción de Wompi (`PENDING`, `APPROVED`, ...), en
 * minúsculas, más `mismatch`: Wompi informó un monto, moneda o referencia que
 * no coincide con el intento, y no se aplicó nada (lo revisa la administración).
 */
export const PAYMENT_INTENT_STATUSES = ["pending", "approved", "declined", "voided", "error", "mismatch"] as const;

/**
 * Qué paga un intento: `fees`, cuotas, multas y mora del lote (con su
 * imputación prevista); `reservation`, el valor de una reserva, que nunca se
 * imputa a cuotas ni queda como saldo a favor.
 */
export const PAYMENT_PURPOSES = ["fees", "reservation"] as const;
export type PaymentPurpose = (typeof PAYMENT_PURPOSES)[number];

/** Id de la transacción en la pasarela. */
const providerTransactionId = (name = "provider_transaction_id") => varchar(name, { length: 255 });

/**
 * Intento de pago iniciado desde el portal. NO es un pago: el pago inmutable
 * (`payments`) solo se crea cuando la pasarela lo aprueba. Lo único que cambia
 * es el estado, una sola vez de `pending` a un estado final (trigger
 * `payment_intents_guard_update`); nunca se borra.
 */
export const paymentIntents = mysqlTable(
  "payment_intents",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    residentId: uuid("resident_id").notNull(),
    provider: mysqlEnum("provider", PAYMENT_PROVIDERS).notNull(),
    /** Referencia que enviamos a la pasarela. Única en todo el sistema. */
    reference: varchar("reference", { length: 255 }).notNull().unique(),
    /** Pesos COP enteros. A Wompi se envía en centavos (`copToCents`). */
    amount: bigint("amount", { mode: "number" }).notNull(),
    status: mysqlEnum("status", PAYMENT_INTENT_STATUSES).notNull().default("pending"),
    purpose: mysqlEnum("purpose", PAYMENT_PURPOSES).notNull().default("fees"),
    /** La reserva que se paga (solo con `purpose = reservation`). */
    reservationId: uuid("reservation_id"),
    /** Id de la transacción en Wompi. */
    providerTransactionId: providerTransactionId(),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    /**
     * Hasta cuándo Wompi deja iniciar el pago (`expiration-time` del checkout,
     * incluido en la firma). Después, el intento queda vencido sin cambiar de
     * estado: el webhook aún puede finalizar un pago iniciado antes.
     */
    expiresAt: utcDatetime("expires_at").notNull(),
    updatedAt: utcDatetime("updated_at").notNull().default(utcNow),
    /** Cuándo llegó a su estado final (approved, declined, voided o error). */
    finalizedAt: utcDatetime("finalized_at"),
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
    foreignKey({
      name: "payment_intents_reservation_fk",
      columns: [t.projectId, t.lotId, t.reservationId],
      foreignColumns: [reservations.projectId, reservations.lotId, reservations.id],
    }),
    check("payment_intents_purpose_reservation", sql`(${t.purpose} = 'reservation') = (${t.reservationId} is not null)`),
    check("payment_intents_amount_positive", sql`${t.amount} > 0`),
    // En centavos (× 100) debe seguir siendo un entero seguro de JavaScript.
    check("payment_intents_amount_max", sql`${t.amount} <= ${sql.raw(String(MAX_COP_FOR_CENTS))}`),
    check("payment_intents_reference_format", sql`${t.reference} regexp '^[A-Za-z0-9_-]{1,255}$'`),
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
    // Intentos vigentes de un lote y residente (MariaDB no tiene índices parciales: el estado va en el índice).
    index("payment_intents_lot_pending_idx").on(t.projectId, t.lotId, t.residentId, t.status, t.expiresAt),
    index("payment_intents_reservation_idx").on(t.projectId, t.reservationId, t.status),
  ],
);

/**
 * Imputación PREVISTA de un intento: cuánto iría a intereses y a capital de
 * cada cuota, calculado al crear el intento. Inmutable. Es solo una previsión:
 * el webhook recalcula con la fecha real del pago y guarda `payment_allocations`.
 */
export const paymentIntentAllocations = mysqlTable(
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
);

/**
 * Pago aprobado. Inmutable. Se inserta en la misma transacción que la
 * actualización del saldo y el comprobante. La unicidad por transacción
 * de la pasarela hace idempotente el webhook.
 */
export const payments = mysqlTable(
  "payments",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    intentId: uuid("intent_id").notNull().unique(),
    provider: mysqlEnum("provider", PAYMENT_PROVIDERS).notNull(),
    providerTransactionId: providerTransactionId().notNull(),
    /** Medio de pago reportado por la pasarela, p. ej. `PSE`. */
    paymentMethod: text("payment_method").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    paidAt: utcDatetime("paid_at").notNull(),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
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
);

/**
 * Imputación REAL de un pago registrado: intereses y capital por cuota, con la
 * fecha real del pago. La escribe el webhook en la misma transacción del pago.
 * Inmutable. Es la fuente de "lo pagado" para el saldo y la mora.
 */
export const paymentAllocations = mysqlTable(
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
    // Destino de la línea de intereses de una factura (mismo proyecto).
    unique("payment_allocations_project_payment_fee_unique").on(t.projectId, t.paymentId, t.feeId),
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
);

/**
 * Comprobante de pago. Uno por pago, con consecutivo por proyecto. Inmutable.
 * Guarda la manzana y el lote que tenía el lote al emitirlo: si después se
 * renumera, el comprobante sigue diciendo lo mismo.
 */
export const receipts = mysqlTable(
  "receipts",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    paymentId: uuid("payment_id").notNull().unique(),
    number: int("number").notNull(),
    blockNumber: varchar("block_number", { length: 5 }).notNull(),
    lotNumber: varchar("lot_number", { length: 5 }).notNull(),
    issuedAt: utcDatetime("issued_at").notNull().default(utcNow),
  },
  (t) => [
    unique("receipts_project_number_unique").on(t.projectId, t.number),
    foreignKey({
      name: "receipts_payment_fk",
      columns: [t.projectId, t.paymentId],
      foreignColumns: [payments.projectId, payments.id],
    }),
    check("receipts_number_positive", sql`${t.number} > 0`),
    // Mismo formato que `lots`.
    check("receipts_block_number_format", sql`${t.blockNumber} regexp '(?-i)^[1-9A-Z][0-9A-Z]{0,4}$'`),
    check("receipts_lot_number_format", sql`${t.lotNumber} regexp '(?-i)^[1-9A-Z][0-9A-Z]{0,4}$'`),
  ],
);

/**
 * Saldo a favor de un lote. Sale de un pago que superó el saldo (`payment_id`)
 * o de un ajuste manual negativo que dejó capital o mora ya pagados de una cuota
 * por encima de lo recalculado desde el origen (`adjustment_id`): exactamente
 * uno de los dos. El de un ajuste guarda cuánto devuelve de capital y de mora.
 * Inmutable. Nunca se aplica solo: queda disponible hasta que la administración
 * decide aplicarlo a cuotas o devolverlo (`lot_credit_movements`).
 */
export const lotCredits = mysqlTable(
  "lot_credits",
  {
    id: id(),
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
    creditedAt: utcDatetime("credited_at").notNull(),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    unique("lot_credits_project_lot_id_unique").on(t.projectId, t.lotId, t.id),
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
    check(
      "lot_credits_one_source",
      sql`(${t.paymentId} is not null) + (${t.adjustmentId} is not null) = 1`,
    ),
    check(
      "lot_credits_refund_breakdown",
      sql`case when ${t.adjustmentId} is null then ${t.refundedCapital} is null and ${t.refundedInterest} is null
        else ${t.refundedCapital} is not null and ${t.refundedInterest} is not null
          and ${t.refundedCapital} >= 0 and ${t.refundedInterest} >= 0
          and ${t.refundedCapital} + ${t.refundedInterest} = ${t.amount} end`,
    ),
    index("lot_credits_lot_idx").on(t.projectId, t.lotId),
  ],
);

export const LOT_CREDIT_MOVEMENT_KINDS = [
  /** Aplicación a cuotas (detalle en `lot_credit_applications`). */
  "application",
  /** Devolución ya hecha por fuera de Kopro. */
  "refund",
  /** Anulación de una aplicación o una devolución: el importe vuelve a estar disponible. */
  "cancellation",
] as const;

/** Medio de una devolución de saldo a favor. Nunca se guardan números de cuenta. */
export const LOT_CREDIT_REFUND_METHODS = REFUND_METHODS;

/**
 * Decisiones de la administración sobre un saldo a favor: aplicarlo a cuotas,
 * registrar una devolución hecha por fuera o anular una de las dos (una sola
 * vez por movimiento, con motivo). Inmutable. Lo disponible de un saldo es su
 * valor menos sus aplicaciones y devoluciones no anuladas.
 */
export const lotCreditMovements = mysqlTable(
  "lot_credit_movements",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    lotCreditId: uuid("lot_credit_id").notNull(),
    kind: mysqlEnum("kind", LOT_CREDIT_MOVEMENT_KINDS).notNull(),
    /** Pesos COP enteros. En una anulación, el del movimiento que anula. */
    amount: bigint("amount", { mode: "number" }).notNull(),
    /** Solo en devoluciones: día en que se hizo, medio y referencia (p. ej. comprobante bancario). */
    refundedOn: date("refunded_on", { mode: "string" }),
    refundMethod: mysqlEnum("refund_method", LOT_CREDIT_REFUND_METHODS),
    refundReference: varchar("refund_reference", { length: 100 }),
    /** Nota opcional de la devolución, o motivo obligatorio de la anulación. */
    note: varchar("note", { length: 300 }),
    /** Solo en anulaciones: el movimiento que anula. Uno por movimiento. */
    cancelledMovementId: uuid("cancelled_movement_id").unique(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    unique("lot_credit_movements_project_lot_id_unique").on(t.projectId, t.lotId, t.id),
    unique("lot_credit_movements_credit_id_unique").on(t.projectId, t.lotId, t.lotCreditId, t.id),
    foreignKey({
      name: "lot_credit_movements_lot_fk",
      columns: [t.projectId, t.lotId],
      foreignColumns: [lots.projectId, lots.id],
    }),
    foreignKey({
      name: "lot_credit_movements_credit_fk",
      columns: [t.projectId, t.lotId, t.lotCreditId],
      foreignColumns: [lotCredits.projectId, lotCredits.lotId, lotCredits.id],
    }),
    // La anulación es del mismo saldo a favor (y del mismo lote y proyecto).
    foreignKey({
      name: "lot_credit_movements_cancelled_fk",
      columns: [t.projectId, t.lotId, t.lotCreditId, t.cancelledMovementId],
      foreignColumns: [t.projectId, t.lotId, t.lotCreditId, t.id],
    }),
    check("lot_credit_movements_amount_positive", sql`${t.amount} > 0`),
    check(
      "lot_credit_movements_kind_fields",
      sql`case ${t.kind}
        when 'refund' then ${t.refundedOn} is not null and ${t.refundMethod} is not null
          and ${t.refundReference} is not null and ${t.cancelledMovementId} is null
        when 'cancellation' then ${t.cancelledMovementId} is not null and ${t.note} is not null
          and ${t.refundedOn} is null and ${t.refundMethod} is null and ${t.refundReference} is null
        else ${t.refundedOn} is null and ${t.refundMethod} is null and ${t.refundReference} is null
          and ${t.cancelledMovementId} is null and ${t.note} is null end`,
    ),
    index("lot_credit_movements_credit_idx").on(t.projectId, t.lotCreditId),
  ],
);

/**
 * Detalle de una aplicación de saldo a favor: mora y capital por cuota. Cuenta
 * como pago de la cuota desde el día del movimiento, mientras no se anule.
 * Inmutable.
 */
export const lotCreditApplications = mysqlTable(
  "lot_credit_applications",
  {
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    movementId: uuid("movement_id").notNull(),
    feeId: uuid("fee_id").notNull(),
    /** Pesos COP enteros. */
    interest: bigint("interest", { mode: "number" }).notNull(),
    capital: bigint("capital", { mode: "number" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.movementId, t.feeId] }),
    foreignKey({
      name: "lot_credit_applications_movement_fk",
      columns: [t.projectId, t.lotId, t.movementId],
      foreignColumns: [lotCreditMovements.projectId, lotCreditMovements.lotId, lotCreditMovements.id],
    }),
    foreignKey({
      name: "lot_credit_applications_fee_fk",
      columns: [t.projectId, t.lotId, t.feeId],
      foreignColumns: [fees.projectId, fees.lotId, fees.id],
    }),
    check(
      "lot_credit_applications_amounts",
      sql`${t.interest} >= 0 and ${t.capital} >= 0 and ${t.interest} + ${t.capital} > 0`,
    ),
    index("lot_credit_applications_fee_idx").on(t.feeId),
  ],
);

export const WEBHOOK_EVENT_OUTCOMES = [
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
] as const;

/**
 * Transacciones de la pasarela ya procesadas por el webhook, con su estado
 * final. Una por transacción: el mismo evento dos veces no hace nada la
 * segunda. Inmutable. `project_id` es null si la referencia no era nuestra.
 */
export const paymentWebhookEvents = mysqlTable(
  "payment_webhook_events",
  {
    id: id(),
    provider: mysqlEnum("provider", PAYMENT_PROVIDERS).notNull(),
    providerTransactionId: providerTransactionId().notNull(),
    projectId: uuid("project_id"),
    intentId: uuid("intent_id"),
    /** Estado final que confirmó la API de la pasarela. */
    status: mysqlEnum("status", PAYMENT_INTENT_STATUSES).notNull(),
    outcome: mysqlEnum("outcome", WEBHOOK_EVENT_OUTCOMES).notNull(),
    /** `timestamp` firmado del evento: fecha del pago si Wompi no informa `finalized_at`. */
    eventAt: utcDatetime("event_at"),
    processedAt: utcDatetime("processed_at").notNull().default(utcNow),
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
);

export const PAYMENT_ALERT_KINDS = [
  /** Un pago o un ajuste (capital o mora pagados de más) dejó saldo a favor: la administración decide qué hacer. */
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
  /** No se pudo generar o firmar una factura electrónica (p. ej. falta la cédula del residente). Nunca bloquea pagos. */
  "invoice_failed",
  /** Una factura o nota crédito lleva más de 24 horas enviada sin que la DIAN la acepte ni la rechace. */
  "dian_stale",
  /** Hay que devolver el pago de una reserva (fuera de Kopro) y registrarlo en el panel. */
  "reservation_refund",
] as const;

/**
 * Alertas de pagos para la administración. Solo cambia una vez: cuando alguien
 * la marca como revisada (trigger `payment_alerts_guard_update`). Nunca se borra.
 * Sin datos personales.
 */
export const paymentAlerts = mysqlTable(
  "payment_alerts",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    kind: mysqlEnum("kind", PAYMENT_ALERT_KINDS).notNull(),
    intentId: uuid("intent_id"),
    paymentId: uuid("payment_id"),
    /** Ajuste que dejó saldo a favor (alertas `credit` de un ajuste). */
    adjustmentId: uuid("adjustment_id"),
    /** Null en alertas que no son de una transacción (`missing_parameter`, saldo a favor de un ajuste). */
    providerTransactionId: providerTransactionId(),
    /** Motivo legible para la administración, sin datos personales. */
    reason: text("reason"),
    /** Evita repetir alertas abiertas sin transacción (p. ej. `proyecto:motivo`). */
    dedupeKey: varchar("dedupe_key", { length: 255 }),
    /** Pesos: el saldo a favor, o lo que informó la pasarela. */
    amount: bigint("amount", { mode: "number" }),
    /** Pesos que esperábamos (en inconsistencias de monto). */
    expectedAmount: bigint("expected_amount", { mode: "number" }),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    reviewedAt: utcDatetime("reviewed_at"),
    reviewedBy: uuid("reviewed_by").references(() => users.id),
    /**
     * 1 mientras la alerta está abierta, null revisada: con `dedupe_key` sostiene una
     * alerta abierta por clave (MariaDB no tiene índices parciales).
     */
    openMarker: tinyint("open_marker").generatedAlwaysAs(sql`case when reviewed_at is null then 1 end`, {
      mode: "stored",
    }),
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
      sql`(${t.providerTransactionId} is not null) + (${t.dedupeKey} is not null) + (${t.adjustmentId} is not null) = 1`,
    ),
    check(
      "payment_alerts_adjustment_kind",
      sql`${t.adjustmentId} is null or ${t.kind} = 'credit'`,
    ),
    // Los null no chocan en un único: equivale al índice parcial `where adjustment_id is not null`.
    unique("payment_alerts_adjustment_unique").on(t.adjustmentId),
    unique("payment_alerts_open_dedupe_unique").on(t.dedupeKey, t.openMarker),
    index("payment_alerts_open_idx").on(t.projectId, t.reviewedAt),
  ],
);
