import { sql } from "drizzle-orm";
import {
  check,
  customType,
  date,
  foreignKey,
  index,
  int,
  mysqlEnum,
  mysqlTable,
  smallint,
  text,
  tinyint,
  unique,
  varchar,
} from "drizzle-orm/mysql-core";

import {
  FREQUENCY_UNITS,
  MAINTENANCE_ORIGINS,
  MAINTENANCE_PHOTO_STAGES,
  MAINTENANCE_PLAN_STATUSES,
  MAINTENANCE_PRIORITIES,
  MAINTENANCE_STATUSES,
} from "../../config/maintenance";

import { id, utcDatetime, utcNow, uuid } from "./columns";
import { pqrRequests } from "./pqr";
import { projects } from "./projects";
import { users } from "./users";

/** Imagen binaria (`mediumblob`). mysql2 la entrega como `Buffer`. */
const mediumBlob = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "mediumblob";
  },
});

/**
 * Mantenimiento preventivo: la tarea diaria crea una orden por cada fecha del
 * plan (`start_on` + k × frecuencia), `lead_days` días antes. `next_on`: la
 * primera fecha del plan aún sin atender (la tarea, la reanudación, el cierre
 * de su orden y el cambio de calendario la mueven; ver `maintenance-schedule.ts`).
 * No se borra: se archiva, y un plan archivado ya no cambia (trigger).
 */
export const maintenancePlans = mysqlTable(
  "maintenance_plans",
  {
    id: id(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    title: varchar("title", { length: 120 }).notNull(),
    description: text("description").notNull(),
    location: varchar("location", { length: 120 }).notNull(),
    priority: mysqlEnum("priority", MAINTENANCE_PRIORITIES).notNull(),
    assignee: varchar("assignee", { length: 120 }),
    startOn: date("start_on", { mode: "string" }).notNull(),
    frequencyEvery: smallint("frequency_every").notNull(),
    frequencyUnit: mysqlEnum("frequency_unit", FREQUENCY_UNITS).notNull(),
    leadDays: smallint("lead_days").notNull(),
    status: mysqlEnum("status", MAINTENANCE_PLAN_STATUSES).notNull().default("active"),
    nextOn: date("next_on", { mode: "string" }).notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    updatedAt: utcDatetime("updated_at").notNull().default(utcNow),
  },
  (t) => [
    unique("maintenance_plans_project_id_unique").on(t.projectId, t.id),
    index("maintenance_plans_status_idx").on(t.status, t.projectId),
    check("maintenance_plans_title_length", sql`char_length(trim(${t.title})) between 1 and 120`),
    check("maintenance_plans_description_length", sql`char_length(trim(${t.description})) between 1 and 3000`),
    check("maintenance_plans_location_length", sql`char_length(trim(${t.location})) between 1 and 120`),
    check("maintenance_plans_assignee_length", sql`${t.assignee} is null or char_length(trim(${t.assignee})) between 1 and 120`),
    check("maintenance_plans_frequency", sql`${t.frequencyEvery} between 1 and 60`),
    // Antelación de 0 a 30 días y menor que la frecuencia (un mes cuenta como 28 días).
    check(
      "maintenance_plans_lead_days",
      sql`${t.leadDays} between 0 and 30
        and ${t.leadDays} < ${t.frequencyEvery} * case ${t.frequencyUnit} when 'day' then 1 when 'week' then 7 else 28 end`,
    ),
  ],
);

/**
 * Orden de trabajo. Consecutivo por proyecto, sin huecos (se numera con el
 * proyecto bloqueado). Correctiva: la crea una persona (`created_by`), sin plan,
 * y puede venir de una PQR. Preventiva: la crea la tarea diaria (sin autor) a
 * partir de un plan, con su fecha de origen (`origin_on`), que no cambia aunque
 * se mueva la fecha prevista (`due_on`). El único por proyecto, plan y fecha de
 * origen impide dos órdenes de la misma fecha aunque la tarea se ejecute dos veces.
 *
 * Mientras está abierta se editan sus datos; número, origen, plan, PQR y autor
 * nunca cambian. Terminada o cancelada ya no cambia; no se borra (trigger).
 * «Atrasada» se calcula al consultar: no es un estado.
 */
export const maintenanceOrders = mysqlTable(
  "maintenance_orders",
  {
    id: id(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    number: int("number").notNull(),
    origin: mysqlEnum("origin", MAINTENANCE_ORIGINS).notNull(),
    planId: uuid("plan_id"),
    originOn: date("origin_on", { mode: "string" }),
    pqrId: uuid("pqr_id"),
    title: varchar("title", { length: 120 }).notNull(),
    description: text("description").notNull(),
    location: varchar("location", { length: 120 }).notNull(),
    priority: mysqlEnum("priority", MAINTENANCE_PRIORITIES).notNull(),
    assignee: varchar("assignee", { length: 120 }),
    dueOn: date("due_on", { mode: "string" }),
    status: mysqlEnum("status", MAINTENANCE_STATUSES).notNull().default("pending"),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    updatedAt: utcDatetime("updated_at").notNull().default(utcNow),
    startedAt: utcDatetime("started_at"),
    closedAt: utcDatetime("closed_at"),
    closedBy: uuid("closed_by").references(() => users.id),
    workDone: text("work_done"),
    doneOn: date("done_on", { mode: "string" }),
    cancelReason: varchar("cancel_reason", { length: 500 }),
  },
  (t) => [
    unique("maintenance_orders_project_number_unique").on(t.projectId, t.number),
    unique("maintenance_orders_project_id_unique").on(t.projectId, t.id),
    // En MariaDB un único admite varios NULL: las correctivas (sin plan ni fecha de origen) no chocan.
    unique("maintenance_orders_plan_origin_unique").on(t.projectId, t.planId, t.originOn),
    index("maintenance_orders_queue_idx").on(t.projectId, t.status, t.dueOn),
    index("maintenance_orders_pqr_idx").on(t.projectId, t.pqrId),
    foreignKey({
      name: "maintenance_orders_plan_fk",
      columns: [t.projectId, t.planId],
      foreignColumns: [maintenancePlans.projectId, maintenancePlans.id],
    }),
    foreignKey({
      name: "maintenance_orders_pqr_fk",
      columns: [t.projectId, t.pqrId],
      foreignColumns: [pqrRequests.projectId, pqrRequests.id],
    }),
    check("maintenance_orders_number_positive", sql`${t.number} > 0`),
    check("maintenance_orders_title_length", sql`char_length(trim(${t.title})) between 1 and 120`),
    check("maintenance_orders_description_length", sql`char_length(trim(${t.description})) between 1 and 3000`),
    check("maintenance_orders_location_length", sql`char_length(trim(${t.location})) between 1 and 120`),
    check("maintenance_orders_assignee_length", sql`${t.assignee} is null or char_length(trim(${t.assignee})) between 1 and 120`),
    // Preventiva ⇔ con plan, fecha de origen y fecha prevista, y sin autor; correctiva ⇔ sin plan ni
    // fecha de origen y con autor. Solo una correctiva viene de una PQR.
    check(
      "maintenance_orders_origin_consistent",
      sql`(${t.origin} = 'preventive') = (${t.planId} is not null)
        and (${t.planId} is null) = (${t.originOn} is null)
        and (${t.origin} = 'corrective') = (${t.createdBy} is not null)
        and (${t.origin} = 'corrective' or ${t.dueOn} is not null)
        and (${t.origin} = 'corrective' or ${t.pqrId} is null)`,
    ),
    // Cerrada (terminada o cancelada) ⇔ con fecha y autor del cierre.
    check(
      "maintenance_orders_closed_consistent",
      sql`(${t.status} in ('done', 'cancelled')) = (${t.closedAt} is not null)
        and (${t.closedAt} is null) = (${t.closedBy} is null)`,
    ),
    // Terminada ⇔ con qué se hizo y su fecha; cancelada ⇔ con motivo.
    check(
      "maintenance_orders_done_consistent",
      sql`(${t.status} = 'done') = (${t.workDone} is not null)
        and (${t.status} = 'done') = (${t.doneOn} is not null)
        and (${t.workDone} is null or char_length(trim(${t.workDone})) between 1 and 3000)`,
    ),
    check(
      "maintenance_orders_cancel_consistent",
      sql`(${t.status} = 'cancelled') = (${t.cancelReason} is not null)
        and (${t.cancelReason} is null or char_length(trim(${t.cancelReason})) between 1 and 500)`,
    ),
    check("maintenance_orders_started", sql`${t.status} <> 'in_progress' or ${t.startedAt} is not null`),
  ],
);

/** Nota de avance de una orden abierta. Inmutable: no se edita ni se borra (trigger). */
export const maintenanceNotes = mysqlTable(
  "maintenance_notes",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    orderId: uuid("order_id").notNull(),
    body: text("body").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    index("maintenance_notes_order_idx").on(t.projectId, t.orderId, t.createdAt),
    foreignKey({
      name: "maintenance_notes_order_fk",
      columns: [t.projectId, t.orderId],
      foreignColumns: [maintenanceOrders.projectId, maintenanceOrders.id],
    }),
    check("maintenance_notes_body_length", sql`char_length(trim(${t.body})) between 1 and 3000`),
  ],
);

/**
 * Foto de una orden: hasta 3 de «Antes» (al crearla) y hasta 3 de «Después»
 * (al terminarla). JPEG comprobado por su contenido y sin metadatos, de máximo
 * 300 KB y 1.600 píxeles por lado, como en las PQR. Nunca sale por una URL
 * pública. Solo entra en una orden abierta e inmutable (trigger).
 */
export const maintenancePhotos = mysqlTable(
  "maintenance_photos",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    orderId: uuid("order_id").notNull(),
    stage: mysqlEnum("stage", MAINTENANCE_PHOTO_STAGES).notNull(),
    position: tinyint("position").notNull(),
    jpeg: mediumBlob("jpeg").notNull(),
    width: smallint("width").notNull(),
    height: smallint("height").notNull(),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    unique("maintenance_photos_position_unique").on(t.projectId, t.orderId, t.stage, t.position),
    foreignKey({
      name: "maintenance_photos_order_fk",
      columns: [t.projectId, t.orderId],
      foreignColumns: [maintenanceOrders.projectId, maintenanceOrders.id],
    }),
    check("maintenance_photos_position", sql`${t.position} between 1 and 3`),
    check("maintenance_photos_size", sql`length(${t.jpeg}) between 4 and 307200`),
    check("maintenance_photos_dimensions", sql`${t.width} between 1 and 1600 and ${t.height} between 1 and 1600`),
  ],
);
