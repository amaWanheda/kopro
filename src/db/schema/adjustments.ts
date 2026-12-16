import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { authUsers } from "drizzle-orm/supabase";

import { fees } from "./fees";
import { payments } from "./payments";
import { units } from "./units";

/**
 * Ajuste al saldo de una unidad: la única forma de corregir cuotas o pagos.
 * Positivo aumenta la deuda; negativo la disminuye. Inmutable.
 */
export const adjustments = pgTable(
  "adjustments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conjuntoId: uuid("conjunto_id").notNull(),
    unitId: uuid("unit_id").notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    reason: text("reason").notNull(),
    /** Cuota que corrige, si aplica. */
    feeId: uuid("fee_id"),
    /** Pago que corrige, si aplica. */
    paymentId: uuid("payment_id"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => authUsers.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "adjustments_unit_fk",
      columns: [t.conjuntoId, t.unitId],
      foreignColumns: [units.conjuntoId, units.id],
    }),
    foreignKey({
      name: "adjustments_fee_fk",
      columns: [t.conjuntoId, t.feeId],
      foreignColumns: [fees.conjuntoId, fees.id],
    }),
    foreignKey({
      name: "adjustments_payment_fk",
      columns: [t.conjuntoId, t.paymentId],
      foreignColumns: [payments.conjuntoId, payments.id],
    }),
    check("adjustments_amount_not_zero", sql`${t.amount} <> 0`),
    check("adjustments_reason_not_empty", sql`length(trim(${t.reason})) > 0`),
    index("adjustments_unit_idx").on(t.unitId),
  ],
).enableRLS();
