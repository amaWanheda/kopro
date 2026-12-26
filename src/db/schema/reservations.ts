import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  int,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  smallint,
  text,
  tinyint,
  unique,
  varchar,
} from "drizzle-orm/mysql-core";

import { id, utcDatetime, utcNow, uuid } from "./columns";
import { lots } from "./lots";
import { projects } from "./projects";
import { residents } from "./residents";
import { users } from "./users";

export const ZONE_STATUSES = ["active", "inactive"] as const;
export type ZoneStatus = (typeof ZONE_STATUSES)[number];

/**
 * `pending`: espera la aprobación de la administración. `awaiting_payment`: zona
 * con costo; el horario queda apartado hasta `hold_until` mientras el residente
 * paga. Ninguno de los dos necesita una tarea en segundo plano para vencer.
 */
export const RESERVATION_STATUSES = ["pending", "awaiting_payment", "confirmed", "rejected", "cancelled"] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

/**
 * Zona común que se puede reservar (sección «Reservas»). Todas sus condiciones
 * las fija la administración desde el panel. Cambiarlas no toca las reservas ya
 * hechas: cada reserva guarda lo que necesita de la zona al crearse.
 */
export const reservationZones = mysqlTable(
  "reservation_zones",
  {
    id: id(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    name: varchar("name", { length: 80 }).notNull(),
    description: text("description").notNull(),
    rules: text("rules").notNull(),
    capacity: int("capacity").notNull(),
    status: mysqlEnum("status", ZONE_STATUSES).notNull().default("active"),
    minDurationMinutes: int("min_duration_minutes").notNull(),
    maxDurationMinutes: int("max_duration_minutes").notNull(),
    /** Tiempo libre después de cada reserva (p. ej. para la limpieza). */
    bufferMinutes: int("buffer_minutes").notNull(),
    /** Anticipación mínima: horas entre el momento de reservar y el inicio. */
    minAdvanceHours: int("min_advance_hours").notNull(),
    /** Anticipación máxima: días entre el momento de reservar y el inicio. */
    maxAdvanceDays: int("max_advance_days").notNull(),
    /** Reservas futuras (pendientes o confirmadas) que puede tener un lote en esta zona. */
    maxFuturePerLot: int("max_future_per_lot").notNull(),
    /** El residente puede cancelar hasta estas horas antes del inicio. */
    cancelHoursBefore: int("cancel_hours_before").notNull(),
    requiresApproval: boolean("requires_approval").notNull(),
    /** Si un lote en mora puede reservar. */
    allowDelinquent: boolean("allow_delinquent").notNull(),
    /** Costo por reserva en pesos (entero); 0 si es gratis. */
    price: bigint("price", { mode: "number" }).notNull().default(0),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    updatedAt: utcDatetime("updated_at").notNull().default(utcNow),
  },
  (t) => [
    unique("reservation_zones_project_id_unique").on(t.projectId, t.id),
    unique("reservation_zones_project_name_unique").on(t.projectId, t.name),
    check("reservation_zones_name_not_empty", sql`length(trim(${t.name})) > 0`),
    check("reservation_zones_capacity", sql`${t.capacity} between 1 and 10000`),
    check("reservation_zones_min_duration", sql`${t.minDurationMinutes} between 15 and 1440`),
    check("reservation_zones_max_duration", sql`${t.maxDurationMinutes} between ${t.minDurationMinutes} and 1440`),
    check("reservation_zones_buffer", sql`${t.bufferMinutes} between 0 and 1440`),
    check("reservation_zones_min_advance", sql`${t.minAdvanceHours} between 0 and 720`),
    check("reservation_zones_max_advance", sql`${t.maxAdvanceDays} between 1 and 365`),
    check("reservation_zones_advance_order", sql`${t.minAdvanceHours} < ${t.maxAdvanceDays} * 24`),
    check("reservation_zones_max_future", sql`${t.maxFuturePerLot} between 1 and 100`),
    check("reservation_zones_cancel_hours", sql`${t.cancelHoursBefore} between 0 and 720`),
    check("reservation_zones_price", sql`${t.price} between 0 and 100000000`),
  ],
);

/**
 * Horario de una zona por día de la semana (0 = domingo … 6 = sábado), en
 * minutos desde la medianoche de Bogotá. Sin fila, la zona está cerrada ese día.
 * Si el cierre es menor que la apertura, cierra al día siguiente (14:00 a 02:00).
 */
export const reservationZoneHours = mysqlTable(
  "reservation_zone_hours",
  {
    projectId: uuid("project_id").notNull(),
    zoneId: uuid("zone_id").notNull(),
    weekday: tinyint("weekday").notNull(),
    opensMinute: smallint("opens_minute").notNull(),
    closesMinute: smallint("closes_minute").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.zoneId, t.weekday] }),
    foreignKey({
      name: "reservation_zone_hours_zone_fk",
      columns: [t.projectId, t.zoneId],
      foreignColumns: [reservationZones.projectId, reservationZones.id],
    }),
    check("reservation_zone_hours_weekday", sql`${t.weekday} between 0 and 6`),
    check("reservation_zone_hours_opens", sql`${t.opensMinute} between 0 and 1439`),
    check("reservation_zone_hours_closes", sql`${t.closesMinute} between 0 and 1439`),
    check("reservation_zone_hours_not_empty", sql`${t.opensMinute} <> ${t.closesMinute}`),
  ],
);

/**
 * Cierre de una zona por mantenimiento, con motivo obligatorio que ve el
 * residente. Terminarlo antes deja la hora en `ended_early_at`; la fila no se borra.
 */
export const reservationClosures = mysqlTable(
  "reservation_closures",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    zoneId: uuid("zone_id").notNull(),
    startsAt: utcDatetime("starts_at").notNull(),
    endsAt: utcDatetime("ends_at").notNull(),
    reason: text("reason").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    endedEarlyAt: utcDatetime("ended_early_at"),
    endedBy: uuid("ended_by").references(() => users.id),
  },
  (t) => [
    unique("reservation_closures_project_id_unique").on(t.projectId, t.id),
    index("reservation_closures_zone_idx").on(t.projectId, t.zoneId, t.startsAt),
    foreignKey({
      name: "reservation_closures_zone_fk",
      columns: [t.projectId, t.zoneId],
      foreignColumns: [reservationZones.projectId, reservationZones.id],
    }),
    check("reservation_closures_range", sql`${t.endsAt} > ${t.startsAt}`),
    check("reservation_closures_reason_not_empty", sql`length(trim(${t.reason})) > 0`),
    check(
      "reservation_closures_ended_early",
      sql`${t.endedEarlyAt} is null or (${t.endedEarlyAt} >= ${t.startsAt} and ${t.endedEarlyAt} < ${t.endsAt})`,
    ),
    check("reservation_closures_ended_by", sql`(${t.endedEarlyAt} is null) = (${t.endedBy} is null)`),
  ],
);

/**
 * Reserva de una zona por el residente de un lote. Inicio y fin en UTC. Guarda
 * el tiempo libre y el plazo para cancelar que regían al crearla. Las filas
 * nunca se borran: cada cambio de estado deja quién, cuándo y el motivo.
 */
export const reservations = mysqlTable(
  "reservations",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    zoneId: uuid("zone_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    residentId: uuid("resident_id").notNull(),
    startsAt: utcDatetime("starts_at").notNull(),
    endsAt: utcDatetime("ends_at").notNull(),
    attendees: int("attendees").notNull(),
    bufferMinutes: int("buffer_minutes").notNull(),
    /** Hasta cuándo puede cancelar el residente (según la zona al reservar). */
    cancelUntil: utcDatetime("cancel_until").notNull(),
    status: mysqlEnum("status", RESERVATION_STATUSES).notNull(),
    statusReason: text("status_reason"),
    statusChangedAt: utcDatetime("status_changed_at"),
    statusChangedByUserId: uuid("status_changed_by_user_id").references(() => users.id),
    statusChangedByResidentId: uuid("status_changed_by_resident_id"),
    /** Cambio hecho por el sistema (el aviso de la pasarela), sin usuario ni residente. */
    statusChangedBySystem: boolean("status_changed_by_system").notNull().default(false),
    /** El cierre por mantenimiento que la canceló, si fue así. */
    closureId: uuid("closure_id"),
    /** Valor de la reserva en pesos enteros, con el IVA incluido, el de la zona al crearla; 0 si es gratis. */
    price: bigint("price", { mode: "number" }).notNull().default(0),
    /** Hasta cuándo queda apartado el horario mientras el residente paga (`awaiting_payment`). */
    holdUntil: utcDatetime("hold_until"),
    /**
     * El pago que la confirmó. Su llave compuesta (`reservations_payment_fk`, a
     * `payments` por proyecto, lote y pago) está escrita a mano en la migración
     * 0019: declararla aquí crearía un ciclo de tipos con `payment_intents`.
     */
    paymentId: uuid("payment_id"),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    // Destino de la llave del intento de pago de la reserva: es de ese proyecto y de ese lote.
    unique("reservations_project_lot_id_unique").on(t.projectId, t.lotId, t.id),
    unique("reservations_payment_unique").on(t.paymentId),
    index("reservations_zone_time_idx").on(t.projectId, t.zoneId, t.startsAt),
    index("reservations_lot_idx").on(t.projectId, t.lotId, t.zoneId, t.startsAt),
    index("reservations_status_idx").on(t.projectId, t.status, t.startsAt),
    foreignKey({
      name: "reservations_zone_fk",
      columns: [t.projectId, t.zoneId],
      foreignColumns: [reservationZones.projectId, reservationZones.id],
    }),
    foreignKey({
      name: "reservations_lot_fk",
      columns: [t.projectId, t.lotId],
      foreignColumns: [lots.projectId, lots.id],
    }),
    foreignKey({
      name: "reservations_resident_fk",
      columns: [t.projectId, t.residentId],
      foreignColumns: [residents.projectId, residents.id],
    }),
    foreignKey({
      name: "reservations_changed_by_resident_fk",
      columns: [t.projectId, t.statusChangedByResidentId],
      foreignColumns: [residents.projectId, residents.id],
    }),
    foreignKey({
      name: "reservations_closure_fk",
      columns: [t.projectId, t.closureId],
      foreignColumns: [reservationClosures.projectId, reservationClosures.id],
    }),
    check("reservations_range", sql`${t.endsAt} > ${t.startsAt}`),
    check("reservations_attendees", sql`${t.attendees} between 1 and 10000`),
    check("reservations_buffer", sql`${t.bufferMinutes} between 0 and 1440`),
    check("reservations_cancel_until", sql`${t.cancelUntil} <= ${t.startsAt}`),
    check(
      "reservations_changed_by",
      sql`(${t.statusChangedByUserId} is not null) + (${t.statusChangedByResidentId} is not null) + (${t.statusChangedBySystem} <> 0) <= 1`,
    ),
    check(
      "reservations_changed_at",
      sql`(${t.statusChangedAt} is null) = (${t.statusChangedByUserId} is null and ${t.statusChangedByResidentId} is null and ${t.statusChangedBySystem} = 0)`,
    ),
    check("reservations_price", sql`${t.price} between 0 and 100000000`),
    // Apartado: solo mientras se espera el pago de una reserva con costo, y nunca más allá del inicio.
    check("reservations_hold_awaiting", sql`${t.status} <> 'awaiting_payment' or ${t.holdUntil} is not null`),
    check("reservations_hold_paid", sql`${t.holdUntil} is null or (${t.price} > 0 and ${t.holdUntil} <= ${t.startsAt})`),
    // Una reserva con costo confirmada tiene su pago; una gratis, nunca.
    check("reservations_paid_confirmed", sql`${t.status} <> 'confirmed' or ${t.price} = 0 or ${t.paymentId} is not null`),
    check("reservations_payment_paid", sql`${t.paymentId} is null or (${t.price} > 0 and ${t.status} in ('confirmed', 'cancelled'))`),
    // Rechazar o cancelar desde el panel exige un motivo.
    check(
      "reservations_staff_reason",
      sql`${t.status} not in ('rejected', 'cancelled') or ${t.statusChangedByUserId} is null or length(trim(${t.statusReason})) > 0`,
    ),
    check("reservations_rejected_by_staff", sql`${t.status} <> 'rejected' or ${t.statusChangedByUserId} is not null`),
    check("reservations_closure_cancelled", sql`${t.closureId} is null or ${t.status} = 'cancelled'`),
  ],
);
