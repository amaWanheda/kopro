import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  date,
  foreignKey,
  index,
  mysqlEnum,
  mysqlTable,
  text,
  unique,
} from "drizzle-orm/mysql-core";

import { FEE_KINDS } from "../../config/fees";

import { id, utcDatetime, utcNow, uuid } from "./columns";
import { lots } from "./lots";
import { projects } from "./projects";
import { users } from "./users";

/** Solo la ordinaria genera intereses de mora; la extraordinaria y la multa no. */
export { FEE_KINDS };

/**
 * Definición mensual de la cuota ordinaria: una sola por proyecto y mes, con
 * el valor vigente. Las cuotas ordinarias de cada lote se enlazan a ella. Su
 * valor se puede editar (mes en curso y futuros): las cuotas de los lotes no se
 * tocan, la diferencia va en un ajuste por lote (`adjustments.fee_month_id`).
 */
export const feeMonths = mysqlTable(
  "fee_months",
  {
    id: id(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    /** Primer día del mes, p. ej. `2026-12-01`. */
    period: date("period", { mode: "string" }).notNull(),
    /** Valor vigente por lote en COP (entero): el de los lotes que se asignen después. */
    amount: bigint("amount", { mode: "number" }).notNull(),
    /** Acta de asamblea que aprobó el valor. */
    assemblyReference: text("assembly_reference").notNull(),
    createdBy: uuid("created_by").references(() => users.id).notNull(),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    updatedAt: utcDatetime("updated_at").notNull().default(utcNow),
  },
  (t) => [
    unique("fee_months_project_period_unique").on(t.projectId, t.period),
    unique("fee_months_project_id_unique").on(t.projectId, t.id),
    check("fee_months_amount_positive", sql`${t.amount} > 0`),
    check("fee_months_period_first_day", sql`dayofmonth(${t.period}) = 1`),
    check("fee_months_assembly_reference_not_empty", sql`length(trim(${t.assemblyReference})) > 0`),
  ],
);

/**
 * Cuota de administración de un lote en un periodo. Inmutable: no se
 * edita ni se borra (trigger en la migración); se corrige con un ajuste.
 * El valor lo fija la asamblea y llega como parámetro al generar las cuotas.
 * El vencimiento y el último día sin mora son parámetros del proyecto.
 * Toda ordinaria se enlaza a la definición de su mes (`fee_months`).
 */
export const fees = mysqlTable(
  "fees",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    /** Primer día del mes del periodo, p. ej. `2026-12-01`. */
    period: date("period", { mode: "string" }).notNull(),
    kind: mysqlEnum("kind", FEE_KINDS).notNull(),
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
     * definición del mes (`fee_months`) y sostiene el único de una ordinaria por
     * lote y periodo. Si la definición falta, un trigger la crea con el valor de
     * la cuota (inserciones directas).
     */
    ordinaryPeriod: date("ordinary_period", { mode: "string" }).generatedAlwaysAs(
      sql`case when kind = 'ordinary' then period end`,
      { mode: "stored" },
    ),
    createdBy: uuid("created_by").references(() => users.id).notNull(),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    // Una sola cuota ordinaria por lote y periodo (extraordinarias y multas, las que se aprueben).
    // `ordinary_period` es null fuera de las ordinarias, y los null no chocan en un único.
    unique("fees_ordinary_lot_period_unique").on(t.projectId, t.lotId, t.ordinaryPeriod),
    unique("fees_project_id_unique").on(t.projectId, t.id),
    // Destino de la llave de las imputaciones: la cuota es del mismo lote que el intento o el pago.
    unique("fees_project_lot_id_unique").on(t.projectId, t.lotId, t.id),
    foreignKey({
      name: "fees_lot_fk",
      columns: [t.projectId, t.lotId],
      foreignColumns: [lots.projectId, lots.id],
    }),
    check("fees_amount_positive", sql`${t.amount} > 0`),
    check("fees_period_first_day", sql`dayofmonth(${t.period}) = 1`),
    check("fees_assembly_reference_not_empty", sql`length(trim(${t.assemblyReference})) > 0`),
    check(
      "fees_fine_reason",
      sql`case when ${t.kind} = 'fine'
        then ${t.reason} is not null and char_length(trim(${t.reason})) between 1 and 300
        else ${t.reason} is null end`,
    ),
    // Solo en una ordinaria, y dentro del mes de su periodo.
    check(
      "fees_assigned_on_in_period",
      sql`${t.assignedOn} is null or (${t.kind} = 'ordinary'
        and ${t.assignedOn} >= ${t.period} and ${t.assignedOn} < ${t.period} + interval 1 month)`,
    ),
    foreignKey({
      name: "fees_fee_month_fk",
      columns: [t.projectId, t.ordinaryPeriod],
      foreignColumns: [feeMonths.projectId, feeMonths.period],
    }),
    index("fees_project_period_idx").on(t.projectId, t.period),
  ],
);
