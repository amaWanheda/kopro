import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, mysqlEnum, mysqlTable, tinyint, unique, varchar } from "drizzle-orm/mysql-core";

import {
  GATE_ANNOUNCEMENT_STATUSES,
  GATE_AUTHORIZERS,
  GATE_PACKAGE_STATUSES,
  GATE_VISIT_KINDS,
  GATE_VISIT_OUTCOMES,
} from "../../config/gate";

import { id, utcDatetime, utcNow, uuid } from "./columns";
import { lots } from "./lots";
import { residents } from "./residents";
import { users } from "./users";

/*
 * Portería: anuncios de visita del residente, visitas registradas por el portero
 * y paquetes. Ley 1581: solo el nombre de la persona o empresa, la placa y los
 * textos libres; nunca su cédula, teléfono ni foto. A los 90 días del cierre la
 * tarea diaria borra esos campos (`purged_at`): se conservan lote, tipo, fechas
 * y estado. Las filas nunca se borran y solo cambian como dicen los triggers de
 * la migración 0024.
 *
 * Placas: en mayúsculas y sin espacios ni guiones (`ABC123`).
 */

/**
 * Anuncio del residente para el lote de su sesión: un día o un rango de hasta
 * 30 días (fechas de Bogotá), con hasta 60 días de antelación. Vigente si no se
 * canceló, su última fecha no pasó y el residente sigue en el lote (se calcula
 * al consultar: al dejar el lote o darse de baja deja de estarlo en ese momento).
 */
export const gateAnnouncements = mysqlTable(
  "gate_announcements",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    residentId: uuid("resident_id").notNull(),
    kind: mysqlEnum("kind", GATE_VISIT_KINDS).notNull(),
    visitorName: varchar("visitor_name", { length: 80 }),
    plate: varchar("plate", { length: 10 }),
    startsOn: date("starts_on", { mode: "string" }).notNull(),
    endsOn: date("ends_on", { mode: "string" }).notNull(),
    status: mysqlEnum("status", GATE_ANNOUNCEMENT_STATUSES).notNull().default("active"),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    cancelledAt: utcDatetime("cancelled_at"),
    purgedAt: utcDatetime("purged_at"),
  },
  (t) => [
    unique("gate_announcements_project_id_unique").on(t.projectId, t.id),
    // Para que una visita solo use un anuncio de su mismo lote (llave foránea de `gate_visits`).
    unique("gate_announcements_project_id_lot_unique").on(t.projectId, t.id, t.lotId),
    index("gate_announcements_lot_idx").on(t.projectId, t.lotId, t.endsOn),
    index("gate_announcements_today_idx").on(t.projectId, t.status, t.startsOn, t.endsOn),
    foreignKey({ name: "gate_announcements_lot_fk", columns: [t.projectId, t.lotId], foreignColumns: [lots.projectId, lots.id] }),
    foreignKey({
      name: "gate_announcements_resident_fk",
      columns: [t.projectId, t.residentId],
      foreignColumns: [residents.projectId, residents.id],
    }),
    check(
      "gate_announcements_name",
      sql`(${t.purgedAt} is not null or ${t.visitorName} is not null)
        and (${t.visitorName} is null or char_length(trim(${t.visitorName})) between 1 and 80)`,
    ),
    check("gate_announcements_plate", sql`${t.plate} is null or ${t.plate} regexp '(?-i)^[A-Z0-9]{2,10}$'`),
    check("gate_announcements_purged", sql`${t.purgedAt} is null or (${t.visitorName} is null and ${t.plate} is null)`),
    // Rango de hasta 30 días y hasta 60 días de antelación, contados desde el día de creación en Bogotá (UTC−5).
    check(
      "gate_announcements_dates",
      sql`${t.endsOn} >= ${t.startsOn}
        and ${t.endsOn} <= ${t.startsOn} + interval 29 day
        and ${t.startsOn} >= cast(${t.createdAt} - interval 5 hour as date)
        and ${t.startsOn} <= cast(${t.createdAt} - interval 5 hour as date) + interval 60 day`,
    ),
    check(
      "gate_announcements_cancelled",
      sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null)
        and (${t.cancelledAt} is null or ${t.cancelledAt} >= ${t.createdAt})`,
    ),
  ],
);

/**
 * Visita registrada en la entrada: anunciada (`announcement_id`) o no (con quién
 * la autorizó), o rechazada (con el motivo). La hora la pone el servidor. No se
 * edita: solo se registra la salida (una vez), se anula con un motivo o se borran
 * sus datos personales a los 90 días. Nombre y placa se copian del anuncio al
 * entrar, para que cada fila se borre por su cuenta.
 */
export const gateVisits = mysqlTable(
  "gate_visits",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    announcementId: uuid("announcement_id"),
    kind: mysqlEnum("kind", GATE_VISIT_KINDS).notNull(),
    visitorName: varchar("visitor_name", { length: 80 }),
    plate: varchar("plate", { length: 10 }),
    outcome: mysqlEnum("outcome", GATE_VISIT_OUTCOMES).notNull(),
    /** Solo en las no anunciadas que entraron. */
    authorizedBy: mysqlEnum("authorized_by", GATE_AUTHORIZERS),
    deniedReason: varchar("denied_reason", { length: 300 }),
    /** Hora de la entrada o del rechazo, puesta por el servidor. */
    recordedAt: utcDatetime("recorded_at").notNull().default(utcNow),
    recordedBy: uuid("recorded_by")
      .notNull()
      .references(() => users.id),
    exitedAt: utcDatetime("exited_at"),
    exitedBy: uuid("exited_by").references(() => users.id),
    voidedAt: utcDatetime("voided_at"),
    voidedBy: uuid("voided_by").references(() => users.id),
    voidReason: varchar("void_reason", { length: 300 }),
    purgedAt: utcDatetime("purged_at"),
    /**
     * 1 mientras está adentro (entró, sin salida ni anulación); null si no. Para la
     * lista «Adentro» y para el único que impide dos entradas abiertas del mismo
     * anuncio (los null no chocan en un único).
     */
    insideMarker: tinyint("inside_marker").generatedAlwaysAs(
      sql`case when outcome = 'entered' and exited_at is null and voided_at is null then 1 end`,
      { mode: "stored" },
    ),
  },
  (t) => [
    unique("gate_visits_project_id_unique").on(t.projectId, t.id),
    unique("gate_visits_open_announcement_unique").on(t.projectId, t.announcementId, t.insideMarker),
    index("gate_visits_recorded_idx").on(t.projectId, t.recordedAt),
    index("gate_visits_lot_idx").on(t.projectId, t.lotId, t.recordedAt),
    index("gate_visits_inside_idx").on(t.projectId, t.insideMarker),
    foreignKey({ name: "gate_visits_lot_fk", columns: [t.projectId, t.lotId], foreignColumns: [lots.projectId, lots.id] }),
    foreignKey({
      name: "gate_visits_announcement_fk",
      columns: [t.projectId, t.announcementId, t.lotId],
      foreignColumns: [gateAnnouncements.projectId, gateAnnouncements.id, gateAnnouncements.lotId],
    }),
    check(
      "gate_visits_name",
      sql`(${t.purgedAt} is not null or ${t.visitorName} is not null)
        and (${t.visitorName} is null or char_length(trim(${t.visitorName})) between 1 and 80)`,
    ),
    check("gate_visits_plate", sql`${t.plate} is null or ${t.plate} regexp '(?-i)^[A-Z0-9]{2,10}$'`),
    // Quién autorizó: exigido en las no anunciadas que entraron, y solo en ellas.
    check(
      "gate_visits_authorizer",
      sql`(${t.announcementId} is null and ${t.outcome} = 'entered') = (${t.authorizedBy} is not null)`,
    ),
    // Motivo del rechazo: exigido al rechazar (salvo ya borrado), y solo entonces.
    check(
      "gate_visits_denied",
      sql`(${t.outcome} = 'denied' or ${t.deniedReason} is null)
        and (${t.outcome} = 'entered' or ${t.purgedAt} is not null or ${t.deniedReason} is not null)
        and (${t.deniedReason} is null or char_length(trim(${t.deniedReason})) between 1 and 300)`,
    ),
    // Salida: solo de quien entró, posterior a la entrada y con su autor.
    check(
      "gate_visits_exit",
      sql`(${t.exitedAt} is null) = (${t.exitedBy} is null)
        and (${t.exitedAt} is null or (${t.outcome} = 'entered' and ${t.exitedAt} > ${t.recordedAt}))`,
    ),
    check(
      "gate_visits_void",
      sql`(${t.voidedAt} is null) = (${t.voidedBy} is null)
        and (${t.voidedAt} is null or ${t.voidedAt} >= ${t.recordedAt})
        and (${t.voidedAt} is not null or ${t.voidReason} is null)
        and (${t.voidedAt} is null or ${t.purgedAt} is not null or ${t.voidReason} is not null)
        and (${t.voidReason} is null or char_length(trim(${t.voidReason})) between 1 and 300)`,
    ),
    // Borrado de datos personales: solo de una visita cerrada, y vacía todos los textos.
    check(
      "gate_visits_purged",
      sql`${t.purgedAt} is null
        or (${t.visitorName} is null and ${t.plate} is null and ${t.deniedReason} is null and ${t.voidReason} is null
            and not (${t.outcome} = 'entered' and ${t.exitedAt} is null and ${t.voidedAt} is null))`,
    ),
  ],
);

/**
 * Paquete para un lote con residente. Queda «Por entregar»; se entrega (con el
 * nombre de quien lo recibe) o se devuelve (con el motivo), una sola vez y sin
 * deshacerse. A los 90 días del cierre se borran sus textos.
 */
export const gatePackages = mysqlTable(
  "gate_packages",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    description: varchar("description", { length: 120 }),
    carrier: varchar("carrier", { length: 60 }),
    status: mysqlEnum("status", GATE_PACKAGE_STATUSES).notNull().default("pending"),
    receivedAt: utcDatetime("received_at").notNull().default(utcNow),
    receivedBy: uuid("received_by")
      .notNull()
      .references(() => users.id),
    closedAt: utcDatetime("closed_at"),
    closedBy: uuid("closed_by").references(() => users.id),
    recipientName: varchar("recipient_name", { length: 80 }),
    returnReason: varchar("return_reason", { length: 300 }),
    purgedAt: utcDatetime("purged_at"),
  },
  (t) => [
    unique("gate_packages_project_id_unique").on(t.projectId, t.id),
    index("gate_packages_status_idx").on(t.projectId, t.status, t.receivedAt),
    index("gate_packages_lot_idx").on(t.projectId, t.lotId, t.receivedAt),
    foreignKey({ name: "gate_packages_lot_fk", columns: [t.projectId, t.lotId], foreignColumns: [lots.projectId, lots.id] }),
    check(
      "gate_packages_description",
      sql`(${t.purgedAt} is not null or ${t.description} is not null)
        and (${t.description} is null or char_length(trim(${t.description})) between 1 and 120)`,
    ),
    check("gate_packages_carrier", sql`${t.carrier} is null or char_length(trim(${t.carrier})) between 1 and 60`),
    check(
      "gate_packages_closed",
      sql`(${t.status} = 'pending') = (${t.closedAt} is null)
        and (${t.closedAt} is null) = (${t.closedBy} is null)
        and (${t.closedAt} is null or ${t.closedAt} >= ${t.receivedAt})`,
    ),
    check(
      "gate_packages_recipient",
      sql`(${t.status} = 'delivered' or ${t.recipientName} is null)
        and (${t.status} <> 'delivered' or ${t.purgedAt} is not null or ${t.recipientName} is not null)
        and (${t.recipientName} is null or char_length(trim(${t.recipientName})) between 1 and 80)`,
    ),
    check(
      "gate_packages_return",
      sql`(${t.status} = 'returned' or ${t.returnReason} is null)
        and (${t.status} <> 'returned' or ${t.purgedAt} is not null or ${t.returnReason} is not null)
        and (${t.returnReason} is null or char_length(trim(${t.returnReason})) between 1 and 300)`,
    ),
    check(
      "gate_packages_purged",
      sql`${t.purgedAt} is null
        or (${t.status} <> 'pending' and ${t.description} is null and ${t.carrier} is null
            and ${t.recipientName} is null and ${t.returnReason} is null)`,
    ),
  ],
);
