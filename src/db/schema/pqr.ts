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

import { PQR_AUTHORS, PQR_STATUSES, PQR_TYPES, PQR_VISIBILITIES } from "../../config/pqr";

import { id, utcDatetime, utcNow, uuid } from "./columns";
import { lots } from "./lots";
import { projects } from "./projects";
import { residents } from "./residents";
import { users } from "./users";

/** Imagen binaria (`mediumblob`). mysql2 la entrega como `Buffer`. */
const mediumBlob = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "mediumblob";
  },
});

/**
 * Plazo de respuesta de las PQR de un proyecto, en días calendario (1 a 60).
 * Sin fila, el plazo es el inicial (15). Cambiarlo no toca las PQR ya creadas:
 * cada una guarda su fecha límite al crearse.
 */
export const pqrSettings = mysqlTable(
  "pqr_settings",
  {
    projectId: uuid("project_id")
      .primaryKey()
      .references(() => projects.id),
    responseDays: smallint("response_days").notNull(),
    updatedBy: uuid("updated_by")
      .notNull()
      .references(() => users.id),
    updatedAt: utcDatetime("updated_at").notNull().default(utcNow),
  },
  (t) => [check("pqr_settings_response_days", sql`${t.responseDays} between 1 and 60`)],
);

/**
 * PQR de un residente sobre el lote de su sesión. Consecutivo por proyecto, sin
 * huecos (se numera con el proyecto bloqueado). La descripción es el primer
 * mensaje (`pqr_messages`). Solo cambian el estado y sus fechas (trigger); no se
 * borra. `answered_at`: primera respuesta, que cumple el plazo.
 */
export const pqrRequests = mysqlTable(
  "pqr_requests",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    number: int("number").notNull(),
    lotId: uuid("lot_id").notNull(),
    residentId: uuid("resident_id").notNull(),
    type: mysqlEnum("type", PQR_TYPES).notNull(),
    subject: varchar("subject", { length: 120 }).notNull(),
    status: mysqlEnum("status", PQR_STATUSES).notNull().default("received"),
    /** Plazo vigente al crearla (días calendario). */
    responseDays: smallint("response_days").notNull(),
    /** Último día (incluido, en Bogotá) para la primera respuesta. */
    dueOn: date("due_on", { mode: "string" }).notNull(),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    /** Último cambio de estado. */
    statusChangedAt: utcDatetime("status_changed_at").notNull().default(utcNow),
    answeredAt: utcDatetime("answered_at"),
    closedAt: utcDatetime("closed_at"),
    closedBy: uuid("closed_by").references(() => users.id),
  },
  (t) => [
    unique("pqr_requests_project_number_unique").on(t.projectId, t.number),
    unique("pqr_requests_project_id_unique").on(t.projectId, t.id),
    index("pqr_requests_resident_idx").on(t.projectId, t.residentId, t.createdAt),
    index("pqr_requests_queue_idx").on(t.projectId, t.status, t.dueOn),
    foreignKey({
      name: "pqr_requests_lot_fk",
      columns: [t.projectId, t.lotId],
      foreignColumns: [lots.projectId, lots.id],
    }),
    foreignKey({
      name: "pqr_requests_resident_fk",
      columns: [t.projectId, t.residentId],
      foreignColumns: [residents.projectId, residents.id],
    }),
    check("pqr_requests_number_positive", sql`${t.number} > 0`),
    check("pqr_requests_subject_length", sql`char_length(trim(${t.subject})) between 1 and 120`),
    check("pqr_requests_response_days", sql`${t.responseDays} between 1 and 60`),
    // Cerrada ⇔ con fecha y autor de cierre; solo se cierra con al menos una respuesta.
    check(
      "pqr_requests_closed_consistent",
      sql`(${t.status} = 'closed') = (${t.closedAt} is not null)
        and (${t.closedAt} is null) = (${t.closedBy} is null)
        and (${t.status} <> 'closed' or ${t.answeredAt} is not null)`,
    ),
    check("pqr_requests_answered_status", sql`${t.status} <> 'answered' or ${t.answeredAt} is not null`),
  ],
);

/**
 * Mensaje de una PQR: del residente (siempre público) o de la administración
 * (respuesta pública o nota interna). Inmutable: no se edita ni se borra
 * (trigger), y no entra en una PQR cerrada (trigger).
 */
export const pqrMessages = mysqlTable(
  "pqr_messages",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    requestId: uuid("request_id").notNull(),
    author: mysqlEnum("author", PQR_AUTHORS).notNull(),
    residentId: uuid("resident_id"),
    userId: uuid("user_id").references(() => users.id),
    visibility: mysqlEnum("visibility", PQR_VISIBILITIES).notNull(),
    body: text("body").notNull(),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    index("pqr_messages_request_idx").on(t.projectId, t.requestId, t.createdAt),
    index("pqr_messages_resident_idx").on(t.projectId, t.residentId, t.createdAt),
    foreignKey({
      name: "pqr_messages_request_fk",
      columns: [t.projectId, t.requestId],
      foreignColumns: [pqrRequests.projectId, pqrRequests.id],
    }),
    foreignKey({
      name: "pqr_messages_resident_fk",
      columns: [t.projectId, t.residentId],
      foreignColumns: [residents.projectId, residents.id],
    }),
    // Un solo autor, del tipo que dice `author`.
    check(
      "pqr_messages_single_author",
      sql`(${t.author} = 'resident') = (${t.residentId} is not null)
        and (${t.author} = 'staff') = (${t.userId} is not null)`,
    ),
    check("pqr_messages_internal_staff_only", sql`${t.visibility} = 'public' or ${t.author} = 'staff'`),
    check("pqr_messages_body_length", sql`char_length(trim(${t.body})) between 1 and 3000`),
  ],
);

/**
 * Foto de una PQR (hasta 3, solo al crearla): JPEG comprobado por su contenido y
 * sin metadatos (EXIF, ubicación), de máximo 300 KB y 1.600 píxeles por lado.
 * Nunca sale por una URL pública. Inmutable (trigger).
 */
export const pqrAttachments = mysqlTable(
  "pqr_attachments",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    requestId: uuid("request_id").notNull(),
    position: tinyint("position").notNull(),
    jpeg: mediumBlob("jpeg").notNull(),
    width: smallint("width").notNull(),
    height: smallint("height").notNull(),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    unique("pqr_attachments_position_unique").on(t.projectId, t.requestId, t.position),
    foreignKey({
      name: "pqr_attachments_request_fk",
      columns: [t.projectId, t.requestId],
      foreignColumns: [pqrRequests.projectId, pqrRequests.id],
    }),
    check("pqr_attachments_position", sql`${t.position} between 1 and 3`),
    check("pqr_attachments_size", sql`length(${t.jpeg}) between 4 and 307200`),
    check("pqr_attachments_dimensions", sql`${t.width} between 1 and 1600 and ${t.height} between 1 and 1600`),
  ],
);
