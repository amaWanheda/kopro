import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  decimal,
  mysqlEnum,
  mysqlTable,
  smallint,
  text,
  varchar,
} from "drizzle-orm/mysql-core";

import { id, utcDatetime, utcNow } from "./columns";

/** Un proyecto inactivo no aparece en el ingreso y sus residentes no pueden entrar. */
export const PROJECT_STATUSES = ["active", "inactive"] as const;

/** Proyecto de lotes. Raíz del aislamiento multi-proyecto. */
export const projects = mysqlTable(
  "projects",
  {
    id: id(),
    name: text("name").notNull(),
    /** NIT sin dígito de verificación ni puntos. */
    nit: varchar("nit", { length: 15 }).notNull().unique(),
    status: mysqlEnum("status", PROJECT_STATUSES).notNull().default("active"),
    /**
     * Tasa de mora aprobada por la asamblea, en % efectivo anual (`25.0000`).
     * Decimal exacto, nunca float. Null hasta que la administración la registre:
     * sin ella no se liquida mora (no se supone).
     */
    lateInterestRatePct: decimal("late_interest_rate_pct", { precision: 7, scale: 4 }),
    /** Día del mes en que vence la cuota ordinaria. */
    feeDueDay: smallint("fee_due_day").notNull().default(1),
    /** Último día del mes en que se paga la cuota ordinaria sin mora. */
    feeGraceDay: smallint("fee_grace_day").notNull().default(5),
    /**
     * Días antes del vencimiento en que el residente ya ve (y puede pagar) la
     * cuota. Las de meses posteriores no se muestran ni se cobran en el portal.
     */
    feeVisibilityDays: smallint("fee_visibility_days").notNull().default(5),
    /** Mínimo de un abono parcial en pesos. Null: solo se paga el total. */
    minPartialPayment: bigint("min_partial_payment", { mode: "number" }),
    /** Minutos que Wompi deja iniciar el pago (`expiration-time` del checkout). */
    checkoutTtlMinutes: smallint("checkout_ttl_minutes").notNull().default(30),
    /** Un intento vigente se reutiliza solo si le quedan al menos estos minutos. */
    checkoutReuseMarginMinutes: smallint("checkout_reuse_margin_minutes").notNull().default(10),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    check("projects_name_not_empty", sql`length(trim(${t.name})) > 0`),
    check("projects_nit_format", sql`${t.nit} regexp '^[0-9]{6,15}$'`),
    check(
      "projects_late_interest_rate_range",
      sql`${t.lateInterestRatePct} >= 0 and ${t.lateInterestRatePct} <= 100`,
    ),
    // Hasta el 28, para que el día exista en todos los meses.
    check(
      "projects_fee_days_range",
      sql`${t.feeDueDay} between 1 and 28 and ${t.feeGraceDay} between ${t.feeDueDay} and 28`,
    ),
    check("projects_fee_visibility_days_range", sql`${t.feeVisibilityDays} between 0 and 28`),
    check("projects_min_partial_payment_positive", sql`${t.minPartialPayment} > 0`),
    check(
      "projects_checkout_minutes_range",
      sql`${t.checkoutTtlMinutes} between 5 and 1440 and ${t.checkoutReuseMarginMinutes} between 0 and ${t.checkoutTtlMinutes} - 1`,
    ),
  ],
);
