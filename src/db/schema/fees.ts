import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  date,
  foreignKey,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { authUsers } from "drizzle-orm/supabase";

import { FEE_KINDS } from "../../config/fees";

import { lots } from "./lots";
import { projects } from "./projects";

export { FEE_KINDS };

/** Solo la ordinaria genera intereses de mora; la extraordinaria y la multa no. */
export const feeKind = pgEnum("fee_kind", FEE_KINDS);

/**
 * Definición mensual de la cuota ordinaria: una sola por proyecto y mes, con
 * el valor vigente. Las cuotas ordinarias de cada lote se enlazan a ella. Su
 * valor se puede editar (mes en curso y futuros): las cuotas de los lotes no se
 * tocan, la diferencia va en un ajuste por lote (`adjustments.fee_month_id`).
 */
export const feeMonths = pgTable(
  "fee_months",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    /** Primer día del mes, p. ej. `2026-12-01`. */
    period: date("period", { mode: "string" }).notNull(),
    /** Valor vigente por lote en COP (entero): el de los lotes que se asignen después. */
    amount: bigint("amount", { mode: "number" }).notNull(),
    /** Acta de asamblea que aprobó el valor. */
    assemblyReference: text("assembly_reference").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => authUsers.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("fee_months_project_period_unique").on(t.projectId, t.period),
    unique("fee_months_project_id_unique").on(t.projectId, t.id),
    check("fee_months_amount_positive", sql`${t.amount} > 0`),
    check("fee_months_period_first_day", sql`extract(day from ${t.period}) = 1`),
    check("fee_months_assembly_reference_not_empty", sql`length(trim(${t.assemblyReference})) > 0`),
  ],
).enableRLS();

/**
 * Cuota de administración de un lote en un periodo. Inmutable: no se
 * edita ni se borra (trigger en la migración); se corrige con un ajuste.
 * El valor lo fija la asamblea y llega como parámetro al generar las cuotas.
 * El vencimiento y el último día sin mora son parámetros del proyecto.
 * Toda ordinaria se enlaza a la definición de su mes (`fee_months`).
 */
export const fees = pgTable(
  "fees",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    /** Primer día del mes del periodo, p. ej. `2026-12-01`. */
    period: date("period", { mode: "string" }).notNull(),
    kind: feeKind("kind").notNull(),
    /** Valor en COP (entero). */
    amount: bigint("amount", { mode: "number" }).notNull(),
    /**
     * Acta de asamblea que aprobó el valor (`Acta 12 de 2026`) o, en una multa,
     * el acta o la decisión del consejo que la impuso.
     */
    assemblyReference: text("assembly_reference").notNull(),
    /** Motivo de la multa (obligatorio en multas; vacío en las cuotas). */
    reason: text("reason"),
    /**
     * Día en que se asignó el lote, si la cuota del mes en curso se le creó al
     * asignarlo: la mora no corre antes de ese día (ni la gracia termina antes).
     * Null en las demás.
     */
    assignedOn: date("assigned_on", { mode: "string" }),
    /**
     * Periodo solo en las ordinarias (null en las demás): enlaza la cuota con la
     * definición del mes (`fee_months`). Si falta, un trigger la crea con el
     * valor de la cuota (inserciones directas y datos anteriores).
     */
    ordinaryPeriod: date("ordinary_period", { mode: "string" }).generatedAlwaysAs(
      sql`case when kind = 'ordinary' then period end`,
    ),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => authUsers.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Una sola cuota ordinaria por lote y periodo (extraordinarias y multas, las que se aprueben).
    uniqueIndex("fees_ordinary_lot_period_unique")
      .on(t.projectId, t.lotId, t.period)
      .where(sql`${t.kind} = 'ordinary'`),
    unique("fees_project_id_unique").on(t.projectId, t.id),
    // Destino de la llave de `payment_intent_fees`: la cuota es del mismo lote que el intento.
    unique("fees_project_lot_id_unique").on(t.projectId, t.lotId, t.id),
    foreignKey({
      name: "fees_lot_fk",
      columns: [t.projectId, t.lotId],
      foreignColumns: [lots.projectId, lots.id],
    }),
    check("fees_amount_positive", sql`${t.amount} > 0`),
    check("fees_period_first_day", sql`extract(day from ${t.period}) = 1`),
    check("fees_assembly_reference_not_empty", sql`length(trim(${t.assemblyReference})) > 0`),
    // Como texto: el valor nuevo del enum no se puede usar en la misma transacción que lo agrega.
    check(
      "fees_fine_reason",
      sql`case when ${t.kind}::text = 'fine'
        then ${t.reason} is not null and length(trim(${t.reason})) between 1 and 300
        else ${t.reason} is null end`,
    ),
    // Solo en una ordinaria, y dentro del mes de su periodo.
    check(
      "fees_assigned_on_in_period",
      sql`${t.assignedOn} is null or (${t.kind}::text = 'ordinary'
        and ${t.assignedOn} >= ${t.period} and ${t.assignedOn} < ${t.period} + interval '1 month')`,
    ),
    foreignKey({
      name: "fees_fee_month_fk",
      columns: [t.projectId, t.ordinaryPeriod],
      foreignColumns: [feeMonths.projectId, feeMonths.period],
    }),
    index("fees_project_period_idx").on(t.projectId, t.period),
  ],
).enableRLS();
