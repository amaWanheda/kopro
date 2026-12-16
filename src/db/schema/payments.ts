import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

import { residents } from "./residents";
import { units } from "./units";

export const paymentProvider = pgEnum("payment_provider", ["wompi"]);

/** Estados de transacción de Wompi. */
export const paymentAttemptStatus = pgEnum("payment_attempt_status", [
  "pending",
  "approved",
  "declined",
  "voided",
  "error",
]);

/**
 * Intento de pago iniciado desde el portal. Es el único registro de dinero
 * que cambia de estado (lo mueve el webhook). El pago real queda en `payments`.
 */
export const paymentAttempts = pgTable(
  "payment_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conjuntoId: uuid("conjunto_id").notNull(),
    unitId: uuid("unit_id").notNull(),
    residentId: uuid("resident_id"),
    provider: paymentProvider("provider").notNull(),
    /** Referencia que enviamos a la pasarela. Única en todo el sistema. */
    reference: text("reference").notNull().unique(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    status: paymentAttemptStatus("status").notNull().default("pending"),
    providerTransactionId: text("provider_transaction_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("payment_attempts_conjunto_id_unique").on(t.conjuntoId, t.id),
    unique("payment_attempts_provider_tx_unique").on(t.provider, t.providerTransactionId),
    foreignKey({
      name: "payment_attempts_unit_fk",
      columns: [t.conjuntoId, t.unitId],
      foreignColumns: [units.conjuntoId, units.id],
    }),
    foreignKey({
      name: "payment_attempts_resident_fk",
      columns: [t.conjuntoId, t.residentId],
      foreignColumns: [residents.conjuntoId, residents.id],
    }),
    check("payment_attempts_amount_positive", sql`${t.amount} > 0`),
    check(
      "payment_attempts_approved_has_tx",
      sql`${t.status} <> 'approved' or ${t.providerTransactionId} is not null`,
    ),
    index("payment_attempts_conjunto_created_idx").on(t.conjuntoId, t.createdAt),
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
    conjuntoId: uuid("conjunto_id").notNull(),
    unitId: uuid("unit_id").notNull(),
    attemptId: uuid("attempt_id").notNull().unique(),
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
    unique("payments_conjunto_id_unique").on(t.conjuntoId, t.id),
    foreignKey({
      name: "payments_unit_fk",
      columns: [t.conjuntoId, t.unitId],
      foreignColumns: [units.conjuntoId, units.id],
    }),
    foreignKey({
      name: "payments_attempt_fk",
      columns: [t.conjuntoId, t.attemptId],
      foreignColumns: [paymentAttempts.conjuntoId, paymentAttempts.id],
    }),
    check("payments_amount_positive", sql`${t.amount} > 0`),
    index("payments_conjunto_paid_idx").on(t.conjuntoId, t.paidAt),
    index("payments_unit_idx").on(t.unitId),
  ],
).enableRLS();

/** Comprobante de pago. Uno por pago, con consecutivo por conjunto. Inmutable. */
export const receipts = pgTable(
  "receipts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conjuntoId: uuid("conjunto_id").notNull(),
    paymentId: uuid("payment_id").notNull().unique(),
    number: integer("number").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("receipts_conjunto_number_unique").on(t.conjuntoId, t.number),
    foreignKey({
      name: "receipts_payment_fk",
      columns: [t.conjuntoId, t.paymentId],
      foreignColumns: [payments.conjuntoId, payments.id],
    }),
    check("receipts_number_positive", sql`${t.number} > 0`),
  ],
).enableRLS();
