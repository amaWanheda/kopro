import { sql } from "drizzle-orm";
import { bigint, check, date, foreignKey, index, mysqlEnum, mysqlTable, unique, varchar } from "drizzle-orm/mysql-core";

import { REFUND_METHODS } from "../../lib/validation/lot-credits";

import { id, utcDatetime, utcNow, uuid } from "./columns";
import { payments } from "./payments";
import { reservations } from "./reservations";
import { users } from "./users";

/** Por qué se debe devolver el pago de una reserva. */
export const RESERVATION_REFUND_ORIGINS = [
  /** El residente la canceló dentro del plazo. */
  "resident_cancelled",
  /** La canceló la administración. */
  "staff_cancelled",
  /** La canceló un cierre por mantenimiento. */
  "maintenance",
  /** El pago llegó tarde y la reserva no se pudo confirmar (o ya estaba cancelada). */
  "late_payment",
  /** Segundo pago de una reserva ya pagada. */
  "extra_payment",
] as const;
export type ReservationRefundOrigin = (typeof RESERVATION_REFUND_ORIGINS)[number];

/**
 * `done`: la administración registró la devolución (hecha fuera de Kopro).
 * `not_needed`: el dinero ya volvió por la pasarela (pago revertido).
 */
export const RESERVATION_REFUND_STATUSES = ["pending", "done", "not_needed"] as const;
export type ReservationRefundStatus = (typeof RESERVATION_REFUND_STATUSES)[number];

/**
 * Devolución del pago de una reserva, siempre por el total del pago. Nace
 * pendiente en la misma transacción que la causa (cancelación, cierre o pago
 * tardío). Solo cambia una vez, de `pending` a `done` o `not_needed`, con sus
 * datos de registro (trigger); nunca se borra. No usa los saldos a favor.
 */
export const reservationRefunds = mysqlTable(
  "reservation_refunds",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    reservationId: uuid("reservation_id").notNull(),
    /** El pago que se devuelve: una devolución por pago. */
    paymentId: uuid("payment_id").notNull().unique(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    origin: mysqlEnum("origin", RESERVATION_REFUND_ORIGINS).notNull(),
    status: mysqlEnum("status", RESERVATION_REFUND_STATUSES).notNull().default("pending"),
    /** Día (Bogotá) en que se devolvió el dinero. */
    refundedOn: date("refunded_on", { mode: "string" }),
    method: mysqlEnum("method", REFUND_METHODS),
    /** Referencia opcional de la devolución (p. ej. el número de la transferencia). */
    reference: varchar("reference", { length: 100 }),
    recordedBy: uuid("recorded_by").references(() => users.id),
    /** Por qué no hizo falta, sin datos personales. */
    note: varchar("note", { length: 300 }),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    resolvedAt: utcDatetime("resolved_at"),
  },
  (t) => [
    unique("reservation_refunds_project_lot_id_unique").on(t.projectId, t.lotId, t.id),
    index("reservation_refunds_status_idx").on(t.projectId, t.status, t.createdAt),
    foreignKey({
      name: "reservation_refunds_reservation_fk",
      columns: [t.projectId, t.lotId, t.reservationId],
      foreignColumns: [reservations.projectId, reservations.lotId, reservations.id],
    }),
    foreignKey({
      name: "reservation_refunds_payment_fk",
      columns: [t.projectId, t.lotId, t.paymentId],
      foreignColumns: [payments.projectId, payments.lotId, payments.id],
    }),
    check("reservation_refunds_amount_positive", sql`${t.amount} > 0`),
    check("reservation_refunds_resolved", sql`(${t.status} = 'pending') = (${t.resolvedAt} is null)`),
    check(
      "reservation_refunds_done",
      sql`(${t.status} = 'done') = (${t.refundedOn} is not null and ${t.method} is not null and ${t.recordedBy} is not null)`,
    ),
    check("reservation_refunds_reference", sql`${t.reference} is null or (${t.status} = 'done' and length(trim(${t.reference})) > 0)`),
    check("reservation_refunds_note", sql`${t.status} <> 'not_needed' or ${t.note} is not null`),
  ],
);
