import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  mysqlEnum,
  mysqlTable,
  text,
  tinyint,
  unique,
} from "drizzle-orm/mysql-core";

import { id, utcDatetime, utcNow, uuid } from "./columns";
import { extraordinaryFees, feeMonths, fees } from "./fees";
import { lots } from "./lots";
import { payments } from "./payments";
import { users } from "./users";

/**
 * `manual`: corrección de la administración. `payment_reversal`: reversión de
 * un pago que la pasarela anuló después de aprobarlo. `credit_note`: rebaja de
 * algo ya pagado y facturado, con nota crédito: no corrige ninguna cuota (lo
 * pagado no cambia), deja todo lo rebajado como saldo a favor del lote.
 */
export const ADJUSTMENT_KINDS = ["manual", "payment_reversal", "credit_note"] as const;

/**
 * Ajuste al saldo de un lote: la única forma de corregir cuotas o pagos.
 * Positivo aumenta la deuda; negativo la disminuye. Inmutable.
 *
 * Una reversión (`payment_reversal`) deshace por completo el pago enlazado:
 * el saldo se calcula como si ese pago y su saldo a favor no existieran. Guarda
 * cuánto revierte de mora, capital y saldo a favor; el pago no se toca.
 */
export const adjustments = mysqlTable(
  "adjustments",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    kind: mysqlEnum("kind", ADJUSTMENT_KINDS).notNull().default("manual"),
    amount: bigint("amount", { mode: "number" }).notNull(),
    reason: text("reason").notNull(),
    /** Cuota que corrige, si aplica. */
    feeId: uuid("fee_id"),
    /** Pago que corrige, si aplica. */
    paymentId: uuid("payment_id"),
    /**
     * Cambio del valor del mes (`fee_months`) que lo originó: la diferencia de la
     * cuota del lote. Null en los demás ajustes.
     */
    feeMonthId: uuid("fee_month_id"),
    /**
     * Corrección del valor de una extraordinaria (`extraordinary_fees`) que lo
     * originó: la diferencia de la cuota del lote. Null en los demás ajustes.
     */
    extraordinaryFeeId: uuid("extraordinary_fee_id"),
    /** Mora, capital y saldo a favor que revierte (solo en `payment_reversal`). */
    reversedInterest: bigint("reversed_interest", { mode: "number" }),
    reversedCapital: bigint("reversed_capital", { mode: "number" }),
    reversedCredit: bigint("reversed_credit", { mode: "number" }),
    /**
     * Valor de reserva que revierte (solo en `payment_reversal` del pago de una
     * reserva, que no tiene mora, capital ni saldo a favor). Null en las demás:
     * las reversiones anteriores a las reservas no lo tienen.
     */
    reversedReservation: bigint("reversed_reservation", { mode: "number" }),
    /** Null solo en las reversiones que registra el sistema (webhook). */
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    /**
     * 1 en las reversiones, null en los demás: con `payment_id` sostiene una reversión
     * por pago (MariaDB no tiene índices parciales y no deja derivar columnas de un `char`).
     */
    reversalMarker: tinyint("reversal_marker").generatedAlwaysAs(
      sql`case when kind = 'payment_reversal' then 1 end`,
      { mode: "stored" },
    ),
  },
  (t) => [
    foreignKey({
      name: "adjustments_lot_fk",
      columns: [t.projectId, t.lotId],
      foreignColumns: [lots.projectId, lots.id],
    }),
    foreignKey({
      name: "adjustments_fee_fk",
      columns: [t.projectId, t.feeId],
      foreignColumns: [fees.projectId, fees.id],
    }),
    foreignKey({
      name: "adjustments_payment_fk",
      columns: [t.projectId, t.paymentId],
      foreignColumns: [payments.projectId, payments.id],
    }),
    foreignKey({
      name: "adjustments_fee_month_fk",
      columns: [t.projectId, t.feeMonthId],
      foreignColumns: [feeMonths.projectId, feeMonths.id],
    }),
    foreignKey({
      name: "adjustments_extraordinary_fee_fk",
      columns: [t.projectId, t.extraordinaryFeeId],
      foreignColumns: [extraordinaryFees.projectId, extraordinaryFees.id],
    }),
    // Una corrección de una extraordinaria es un ajuste manual a una cuota, y no a la vez de un mes.
    check(
      "adjustments_extraordinary_fee_manual",
      sql`${t.extraordinaryFeeId} is null or (${t.kind} = 'manual' and ${t.feeId} is not null and ${t.feeMonthId} is null)`,
    ),
    // Un cambio de valor del mes es un ajuste manual a una cuota.
    check(
      "adjustments_fee_month_manual",
      sql`${t.feeMonthId} is null or (${t.kind} = 'manual' and ${t.feeId} is not null)`,
    ),
    check("adjustments_amount_not_zero", sql`${t.amount} <> 0`),
    check("adjustments_reason_not_empty", sql`length(trim(${t.reason})) > 0`),
    check(
      "adjustments_kind_consistent",
      sql`case when ${t.kind} = 'payment_reversal' then
        ${t.paymentId} is not null and ${t.feeId} is null
        and ${t.reversedInterest} is not null and ${t.reversedCapital} is not null and ${t.reversedCredit} is not null
        and ${t.reversedInterest} >= 0 and ${t.reversedCapital} >= 0 and ${t.reversedCredit} >= 0
        and (${t.reversedReservation} is null or ${t.reversedReservation} >= 0)
        and ${t.amount} = ${t.reversedInterest} + ${t.reversedCapital} + ${t.reversedCredit} + coalesce(${t.reversedReservation}, 0)
      else
        ${t.createdBy} is not null and ${t.reversedInterest} is null
        and ${t.reversedCapital} is null and ${t.reversedCredit} is null and ${t.reversedReservation} is null
      end`,
    ),
    // La rebaja con nota crédito es del pago facturado, sin cuota: disminuye y deja saldo a favor.
    check(
      "adjustments_credit_note_fields",
      sql`${t.kind} <> 'credit_note' or (${t.paymentId} is not null and ${t.feeId} is null and ${t.amount} < 0
        and ${t.feeMonthId} is null and ${t.extraordinaryFeeId} is null)`,
    ),
    // Un pago se revierte una sola vez (idempotencia por transacción de la pasarela).
    unique("adjustments_payment_reversal_unique").on(t.paymentId, t.reversalMarker),
    index("adjustments_lot_idx").on(t.lotId),
    // Destino de las FK compuestas (saldo a favor y alertas de un ajuste): mismo proyecto y lote.
    unique("adjustments_project_lot_id_unique").on(t.projectId, t.lotId, t.id),
  ],
);
