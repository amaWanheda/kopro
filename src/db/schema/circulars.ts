import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  foreignKey,
  index,
  int,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  text,
  unique,
  varchar,
} from "drizzle-orm/mysql-core";

import { CIRCULAR_AUDIENCES, CIRCULAR_STATUSES } from "../../config/circulars";

import { id, utcDatetime, utcNow, uuid } from "./columns";
import { projects } from "./projects";
import { residents } from "./residents";
import { users } from "./users";

/** Archivo binario (`mediumblob`, hasta 16 MB). mysql2 lo entrega como `Buffer`. */
const mediumBlob = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "mediumblob";
  },
});

/**
 * Circular (comunicado de la administración a los residentes en el portal).
 *
 * Nace como borrador (se edita y se borra). Al publicarla recibe el número
 * consecutivo del proyecto (sin huecos: se numera con el proyecto bloqueado) y la
 * fecha; desde entonces solo puede pasar a retirada, una vez, con un motivo
 * (trigger). Destinatarios: todo el proyecto o las manzanas de `circular_blocks`
 * (al menos una: lo comprueba el servidor, la base no puede contar filas de otra
 * tabla en un `check`).
 */
export const circulars = mysqlTable(
  "circulars",
  {
    id: id(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    status: mysqlEnum("status", CIRCULAR_STATUSES).notNull().default("draft"),
    /** Solo al publicar: consecutivo por proyecto. */
    number: int("number"),
    audience: mysqlEnum("audience", CIRCULAR_AUDIENCES).notNull(),
    important: boolean("important").notNull().default(false),
    title: varchar("title", { length: 120 }).notNull(),
    body: text("body").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    updatedAt: utcDatetime("updated_at").notNull().default(utcNow),
    publishedAt: utcDatetime("published_at"),
    publishedBy: uuid("published_by").references(() => users.id),
    withdrawnAt: utcDatetime("withdrawn_at"),
    withdrawnBy: uuid("withdrawn_by").references(() => users.id),
    withdrawalReason: varchar("withdrawal_reason", { length: 500 }),
  },
  (t) => [
    // Varios borradores sin número: en MariaDB un único admite varios NULL.
    unique("circulars_project_number_unique").on(t.projectId, t.number),
    unique("circulars_project_id_unique").on(t.projectId, t.id),
    index("circulars_list_idx").on(t.projectId, t.status, t.publishedAt),
    check("circulars_number_positive", sql`${t.number} is null or ${t.number} > 0`),
    check("circulars_title_length", sql`char_length(trim(${t.title})) between 1 and 120`),
    check("circulars_body_length", sql`char_length(trim(${t.body})) between 1 and 10000`),
    // Número, fecha y autor de la publicación ⇔ ya se publicó (publicada o retirada).
    check(
      "circulars_published_consistent",
      sql`(${t.status} = 'draft') = (${t.number} is null)
        and (${t.status} = 'draft') = (${t.publishedAt} is null)
        and (${t.status} = 'draft') = (${t.publishedBy} is null)`,
    ),
    // Fecha, autor y motivo del retiro ⇔ retirada.
    check(
      "circulars_withdrawn_consistent",
      sql`(${t.status} = 'withdrawn') = (${t.withdrawnAt} is not null)
        and (${t.status} = 'withdrawn') = (${t.withdrawnBy} is not null)
        and (${t.status} = 'withdrawn') = (${t.withdrawalReason} is not null)`,
    ),
    check(
      "circulars_withdrawal_reason_length",
      sql`${t.withdrawalReason} is null or char_length(trim(${t.withdrawalReason})) between 1 and 500`,
    ),
  ],
);

/**
 * Manzanas destinatarias de una circular con `audience = 'blocks'`. Solo cambian
 * mientras es borrador (trigger). Que la manzana exista en el proyecto lo
 * comprueba el servidor al guardar y al publicar (no hay tabla de manzanas).
 */
export const circularBlocks = mysqlTable(
  "circular_blocks",
  {
    projectId: uuid("project_id").notNull(),
    circularId: uuid("circular_id").notNull(),
    blockNumber: varchar("block_number", { length: 5 }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.circularId, t.blockNumber] }),
    foreignKey({
      name: "circular_blocks_circular_fk",
      columns: [t.projectId, t.circularId],
      foreignColumns: [circulars.projectId, circulars.id],
    }),
    // Mismo formato que `lots.block_number`.
    check("circular_blocks_block_format", sql`${t.blockNumber} regexp '(?-i)^[1-9A-Z][0-9A-Z]{0,4}$'`),
  ],
);

/**
 * PDF adjunto de una circular (uno como máximo), comprobado por su contenido, de
 * máximo 4 MB. El nombre ya viene limpio (sin rutas ni caracteres de control).
 * Se pone, se cambia y se quita solo mientras la circular es borrador (trigger);
 * nunca se edita. Nunca sale por una URL pública.
 */
export const circularAttachments = mysqlTable(
  "circular_attachments",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    circularId: uuid("circular_id").notNull(),
    fileName: varchar("file_name", { length: 120 }).notNull(),
    pdf: mediumBlob("pdf").notNull(),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    unique("circular_attachments_circular_unique").on(t.projectId, t.circularId),
    foreignKey({
      name: "circular_attachments_circular_fk",
      columns: [t.projectId, t.circularId],
      foreignColumns: [circulars.projectId, circulars.id],
    }),
    check("circular_attachments_size", sql`length(${t.pdf}) between 5 and 4194304`),
    // Sin rutas (`/`, `\` = char(92)) ni caracteres de control.
    check(
      "circular_attachments_file_name",
      sql`char_length(trim(${t.fileName})) between 1 and 120
        and ${t.fileName} not regexp '[[:cntrl:]]'
        and locate('/', ${t.fileName}) = 0 and locate(char(92), ${t.fileName}) = 0`,
    ),
  ],
);

/**
 * Primera vez que un residente abrió una circular publicada: una sola fila por
 * residente y circular. No se edita ni se borra (trigger). Un lote cuenta como
 * leído si la abrió alguno de sus residentes actuales (se calcula al consultar).
 */
export const circularReads = mysqlTable(
  "circular_reads",
  {
    projectId: uuid("project_id").notNull(),
    circularId: uuid("circular_id").notNull(),
    residentId: uuid("resident_id").notNull(),
    readAt: utcDatetime("read_at").notNull().default(utcNow),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.circularId, t.residentId] }),
    index("circular_reads_resident_idx").on(t.projectId, t.residentId),
    foreignKey({
      name: "circular_reads_circular_fk",
      columns: [t.projectId, t.circularId],
      foreignColumns: [circulars.projectId, circulars.id],
    }),
    foreignKey({
      name: "circular_reads_resident_fk",
      columns: [t.projectId, t.residentId],
      foreignColumns: [residents.projectId, residents.id],
    }),
  ],
);
