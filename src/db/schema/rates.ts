import { sql } from "drizzle-orm";
import {
  check,
  date,
  decimal,
  foreignKey,
  index,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  smallint,
  text,
  unique,
  varchar,
} from "drizzle-orm/mysql-core";

import { id, utcDatetime, utcNow, uuid } from "./columns";
import { lotCreditMovements, payments } from "./payments";
import { projects } from "./projects";
import { users } from "./users";

/** `automatic`: lo trajo la sincronización diaria (datos.gov.co); `manual`: lo registró la administración. */
export const IBC_SOURCES = ["manual", "automatic"] as const;

/**
 * Interés bancario corriente (IBC) certificado por la Superfinanciera, por mes,
 * en % efectivo anual (modalidad consumo y ordinario). Es nacional: no tiene
 * proyecto, y hay uno solo por mes (llave primaria). La tasa de mora del mes es
 * 1,5 × IBC (`lateRateFromIbc`); sin el IBC de un mes no se liquida mora de ese mes.
 *
 * Lo trae cada día la sincronización (`syncIbcRates`), que nunca sobrescribe un
 * valor existente; la administración puede registrarlo a mano como respaldo.
 * Si un pago aplicado ya lo usó (`rate_usages`), no se edita ni se borra
 * (triggers `ibc_rates_guard_*`): se corrige hacia adelante en `rate_corrections`.
 */
export const ibcRates = mysqlTable(
  "ibc_rates",
  {
    /** Primer día del mes: `2026-12-01`. */
    month: date("month", { mode: "string" }).primaryKey(),
    /** % efectivo anual, decimal exacto (`17.8400`). */
    ratePct: decimal("rate_pct", { precision: 7, scale: 4 }).notNull(),
    source: mysqlEnum("source", IBC_SOURCES).notNull().default("manual"),
    /** Número de la resolución de la Superfinanciera (solo en los automáticos). */
    resolution: varchar("resolution", { length: 20 }),
    /** Vigencia certificada (solo en los automáticos): el mes completo. */
    validFrom: date("valid_from", { mode: "string" }),
    validTo: date("valid_to", { mode: "string" }),
    /** Cuándo se obtuvo de datos.gov.co (solo en los automáticos). */
    fetchedAt: utcDatetime("fetched_at"),
    /** Quién lo registró a mano; null en los automáticos (actor: el sistema). */
    recordedBy: uuid("recorded_by").references(() => users.id),
    recordedAt: utcDatetime("recorded_at").notNull().default(utcNow),
  },
  (t) => [
    check("ibc_rates_month_first_day", sql`dayofmonth(${t.month}) = 1`),
    check("ibc_rates_rate_range", sql`${t.ratePct} > 0 and ${t.ratePct} <= 100`),
    check(
      "ibc_rates_source_consistent",
      sql`case when ${t.source} = 'manual' then ${t.recordedBy} is not null
        else ${t.recordedBy} is null and ${t.resolution} is not null and ${t.fetchedAt} is not null
          and ${t.validFrom} = ${t.month} and ${t.validTo} = last_day(${t.month}) end`,
    ),
  ],
);

/**
 * `recorded`: la sincronización guardó el IBC de un mes. `mismatch`: el IBC
 * oficial de un mes difiere del ya registrado (que no se sobrescribe).
 */
export const IBC_NOTICE_KINDS = ["recorded", "mismatch"] as const;

/**
 * Avisos del IBC para la administración. Nacionales, como el IBC: los ve todo
 * el panel. Uno solo por tipo y mes (único). Inmutables salvo `reviewed_*`.
 */
export const ibcNotices = mysqlTable(
  "ibc_notices",
  {
    id: id(),
    kind: mysqlEnum("kind", IBC_NOTICE_KINDS).notNull(),
    /** Primer día del mes. */
    month: date("month", { mode: "string" }).notNull(),
    /** IBC oficial publicado, % efectivo anual. */
    officialPct: decimal("official_pct", { precision: 7, scale: 4 }).notNull(),
    /** Solo en `mismatch`: el IBC ya registrado, que sigue rigiendo. */
    recordedPct: decimal("recorded_pct", { precision: 7, scale: 4 }),
    resolution: varchar("resolution", { length: 20 }).notNull(),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    reviewedAt: utcDatetime("reviewed_at"),
    reviewedBy: uuid("reviewed_by").references(() => users.id),
  },
  (t) => [
    unique("ibc_notices_kind_month_unique").on(t.kind, t.month),
    check("ibc_notices_month_first_day", sql`dayofmonth(${t.month}) = 1`),
    check(
      "ibc_notices_kind_consistent",
      sql`(${t.kind} = 'mismatch') = (${t.recordedPct} is not null)`,
    ),
    check("ibc_notices_reviewed_consistent", sql`(${t.reviewedAt} is null) = (${t.reviewedBy} is null)`),
  ],
);

/**
 * `ibc`: IBC de un mes (nacional). `fee_days`: días de vencimiento y de gracia
 * de un proyecto. `late_rate`: histórico, de cuando cada proyecto tenía su tasa
 * de mora; ya no se registra (la tasa es siempre 1,5 × IBC), pero se conserva
 * en las filas que ya lo usaron.
 */
export const RATE_KINDS = ["ibc", "late_rate", "fee_days"] as const;

/**
 * Corrección de un IBC que ya se usó (o, histórico, de una tasa de mora de
 * proyecto, `late_rate`, que ya no se registra): un valor nuevo
 * que rige desde `effective_from` (incluido) y solo hacia adelante, con su
 * motivo. Inmutable: otra corrección posterior la reemplaza desde su fecha
 * (a igual fecha, la registrada después). Debe regir después del último día
 * ya usado por un pago aplicado (trigger `rate_corrections_forward_only`).
 */
export const rateCorrections = mysqlTable(
  "rate_corrections",
  {
    id: id(),
    kind: mysqlEnum("kind", RATE_KINDS).notNull(),
    /** Solo en `late_rate` (histórico). */
    projectId: uuid("project_id").references(() => projects.id),
    /** Solo en `ibc`: primer día del mes que corrige. */
    month: date("month", { mode: "string" }),
    ratePct: decimal("rate_pct", { precision: 7, scale: 4 }).notNull(),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    reason: text("reason").notNull(),
    recordedBy: uuid("recorded_by").references(() => users.id).notNull(),
    recordedAt: utcDatetime("recorded_at").notNull().default(utcNow),
  },
  (t) => [
    check(
      "rate_corrections_kind_consistent",
      sql`case when ${t.kind} = 'ibc' then
        ${t.projectId} is null and ${t.month} is not null and dayofmonth(${t.month}) = 1
        and ${t.effectiveFrom} between ${t.month} and last_day(${t.month}) and ${t.ratePct} > 0
      else ${t.projectId} is not null and ${t.month} is null and ${t.ratePct} >= 0 end`,
    ),
    check("rate_corrections_rate_range", sql`${t.ratePct} <= 100`),
    check("rate_corrections_reason_not_empty", sql`length(trim(${t.reason})) > 0`),
    index("rate_corrections_lookup_idx").on(t.kind, t.projectId, t.month, t.effectiveFrom),
  ],
);

/**
 * Qué parámetros usó cada pago aplicado para liquidar la mora: los IBC de los
 * meses con mora causada y los días del proyecto, hasta `used_until` (la fecha
 * de liquidación). Bloquea editar esos valores. Inmutable.
 */
export const rateUsages = mysqlTable(
  "rate_usages",
  {
    paymentId: uuid("payment_id").notNull(),
    projectId: uuid("project_id").notNull(),
    kind: mysqlEnum("kind", RATE_KINDS).notNull(),
    /** Primer día del mes (IBC) o `1900-01-01` para la tasa y los días del proyecto. */
    month: date("month", { mode: "string" }).notNull(),
    usedUntil: date("used_until", { mode: "string" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.paymentId, t.kind, t.month] }),
    foreignKey({
      name: "rate_usages_payment_fk",
      columns: [t.projectId, t.paymentId],
      foreignColumns: [payments.projectId, payments.id],
    }),
    index("rate_usages_ibc_idx").on(t.kind, t.month),
    index("rate_usages_project_idx").on(t.projectId, t.kind),
  ],
);

/**
 * Lo mismo que `rate_usages`, para cada aplicación de saldo a favor que liquidó
 * mora (`lot_credit_movements` de tipo `application`): los IBC de los meses con
 * mora causada, la tasa y los días del proyecto, hasta `used_until`. También
 * bloquea editarlos: solo se corrigen hacia adelante. Inmutable.
 */
export const lotCreditRateUsages = mysqlTable(
  "lot_credit_rate_usages",
  {
    movementId: uuid("movement_id").notNull(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    kind: mysqlEnum("kind", RATE_KINDS).notNull(),
    /** Primer día del mes (IBC) o `1900-01-01` para la tasa y los días del proyecto. */
    month: date("month", { mode: "string" }).notNull(),
    usedUntil: date("used_until", { mode: "string" }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.movementId, t.kind, t.month] }),
    foreignKey({
      name: "lot_credit_rate_usages_movement_fk",
      columns: [t.projectId, t.lotId, t.movementId],
      foreignColumns: [lotCreditMovements.projectId, lotCreditMovements.lotId, lotCreditMovements.id],
    }),
    index("lot_credit_rate_usages_ibc_idx").on(t.kind, t.month),
    index("lot_credit_rate_usages_project_idx").on(t.projectId, t.kind),
  ],
);

/**
 * Corrección de los días de vencimiento y de gracia de un proyecto, cuando ya
 * se usaron en un pago aplicado: rige para las cuotas cuyo periodo empieza en
 * `effective_from` (primer día de un mes) o después, solo hacia adelante.
 * Inmutable; debe regir después del último día ya liquidado (trigger).
 */
export const feeDayCorrections = mysqlTable(
  "fee_day_corrections",
  {
    id: id(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    dueDay: smallint("due_day").notNull(),
    graceDay: smallint("grace_day").notNull(),
    reason: text("reason").notNull(),
    recordedBy: uuid("recorded_by").references(() => users.id).notNull(),
    recordedAt: utcDatetime("recorded_at").notNull().default(utcNow),
  },
  (t) => [
    check("fee_day_corrections_first_day", sql`dayofmonth(${t.effectiveFrom}) = 1`),
    check("fee_day_corrections_days_range", sql`${t.dueDay} between 1 and 28 and ${t.graceDay} between ${t.dueDay} and 28`),
    check("fee_day_corrections_reason_not_empty", sql`length(trim(${t.reason})) > 0`),
    index("fee_day_corrections_project_idx").on(t.projectId, t.effectiveFrom),
  ],
);
