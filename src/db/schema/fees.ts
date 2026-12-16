import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  date,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { authUsers } from "drizzle-orm/supabase";

import { units } from "./units";

/**
 * Cuota de administración de una unidad en un periodo. Inmutable: no se
 * edita ni se borra (trigger en la migración); se corrige con un ajuste.
 * El valor lo fija la asamblea y llega como parámetro al generar las cuotas.
 */
export const fees = pgTable(
  "fees",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conjuntoId: uuid("conjunto_id").notNull(),
    unitId: uuid("unit_id").notNull(),
    /** Primer día del mes del periodo, p. ej. `2026-12-01`. */
    period: date("period", { mode: "string" }).notNull(),
    /** Valor en COP (entero). */
    amount: bigint("amount", { mode: "number" }).notNull(),
    dueDate: date("due_date", { mode: "string" }).notNull(),
    /** Acta de asamblea que aprobó el valor, p. ej. `Acta 12 de 2026`. */
    assemblyReference: text("assembly_reference").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => authUsers.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Una sola cuota por unidad y periodo.
    unique("fees_unit_period_unique").on(t.conjuntoId, t.unitId, t.period),
    unique("fees_conjunto_id_unique").on(t.conjuntoId, t.id),
    foreignKey({
      name: "fees_unit_fk",
      columns: [t.conjuntoId, t.unitId],
      foreignColumns: [units.conjuntoId, units.id],
    }),
    check("fees_amount_positive", sql`${t.amount} > 0`),
    check("fees_period_first_day", sql`extract(day from ${t.period}) = 1`),
    check("fees_due_date_in_or_after_period", sql`${t.dueDate} >= ${t.period}`),
    check("fees_assembly_reference_not_empty", sql`length(trim(${t.assemblyReference})) > 0`),
    index("fees_conjunto_period_idx").on(t.conjuntoId, t.period),
  ],
).enableRLS();
