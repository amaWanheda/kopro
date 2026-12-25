import { sql } from "drizzle-orm";
import {
  char,
  check,
  foreignKey,
  index,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  text,
  tinyint,
  unique,
  varchar,
} from "drizzle-orm/mysql-core";

import { DATA_CONSENT_CHANNELS } from "../../config/consent";

import { id, utcDatetime, utcNow, uuid } from "./columns";
import { lots } from "./lots";
import { projects } from "./projects";
import { users } from "./users";

export { DATA_CONSENT_CHANNELS };

/**
 * Residente (propietario o arrendatario). Ley 1581: solo datos mínimos.
 * La cédula NO se guarda en claro: `documentHash` es un HMAC-SHA256 (hex)
 * con un secreto del servidor, para buscar al residente en el ingreso.
 */
export const residents = mysqlTable(
  "residents",
  {
    id: id(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    fullName: text("full_name").notNull(),
    documentHash: char("document_hash", { length: 64 }).notNull(),
    /** Últimos 4 dígitos, solo para mostrar (`•••• 4050`). */
    documentLast4: char("document_last4", { length: 4 }).notNull(),
    /**
     * Cédula cifrada con AES-256-GCM (`src/server/crypto/pii.ts`): versión de la
     * llave, IV aleatorio, etiqueta y cifrado. Solo la abre la facturación. Null
     * hasta que se importa, se edita o el residente ingresa al portal.
     */
    documentEncrypted: varchar("document_encrypted", { length: 255 }),
    /** Celular en formato E.164 (`+573001234567`). Opcional. */
    phone: varchar("phone", { length: 16 }),
    email: text("email"),
    /** Autorización de tratamiento de datos (Ley 1581). */
    dataConsentAt: utcDatetime("data_consent_at"),
    dataConsentVersion: text("data_consent_version"),
    /** Medio por el que el residente autorizó el tratamiento de sus datos. */
    dataConsentChannel: mysqlEnum("data_consent_channel", DATA_CONSENT_CHANNELS),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    /**
     * Baja lógica: la fila nunca se borra (sus pagos, cuotas y ajustes siguen
     * enlazados). Dado de baja no sale en listas ni importación ni ingresa al portal.
     */
    deletedAt: utcDatetime("deleted_at"),
    /** Quién lo dio de baja (usuario de administración). */
    deletedBy: uuid("deleted_by").references(() => users.id),
    /**
     * 1 mientras está activo, null dado de baja: sostiene los únicos entre activos
     * (MariaDB no tiene índices parciales; los null no chocan en un único).
     */
    activeMarker: tinyint("active_marker").generatedAlwaysAs(
      sql`case when deleted_at is null then 1 end`,
      { mode: "stored" },
    ),
  },
  (t) => [
    // Únicos solo entre activos: la misma persona puede volver tras una baja.
    unique("residents_project_document_unique").on(t.projectId, t.documentHash, t.activeMarker),
    check(
      "residents_deleted_complete",
      sql`(${t.deletedAt} is null) = (${t.deletedBy} is null)`,
    ),
    unique("residents_project_id_unique").on(t.projectId, t.id),
    check("residents_full_name_not_empty", sql`length(trim(${t.fullName})) > 0`),
    check("residents_document_hash_format", sql`${t.documentHash} regexp '(?-i)^[0-9a-f]{64}$'`),
    check("residents_document_last4_format", sql`${t.documentLast4} regexp '^[0-9]{4}$'`),
    check("residents_phone_e164", sql`${t.phone} regexp '^[+][1-9][0-9]{7,14}$'`),
    check(
      "residents_consent_complete",
      sql`(${t.dataConsentAt} is null) = (${t.dataConsentVersion} is null)
        and (${t.dataConsentAt} is null) = (${t.dataConsentChannel} is null)`,
    ),
  ],
);

export const RESIDENT_RELATIONS = ["owner", "tenant"] as const;

/** Qué residente tiene cada lote: como máximo uno por lote; un residente puede tener varios. */
export const lotResidents = mysqlTable(
  "lot_residents",
  {
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    residentId: uuid("resident_id").notNull(),
    relation: mysqlEnum("relation", RESIDENT_RELATIONS).notNull(),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    primaryKey({ columns: [t.lotId, t.residentId] }),
    unique("lot_residents_project_lot_unique").on(t.projectId, t.lotId),
    foreignKey({
      name: "lot_residents_lot_fk",
      columns: [t.projectId, t.lotId],
      foreignColumns: [lots.projectId, lots.id],
    }),
    foreignKey({
      name: "lot_residents_resident_fk",
      columns: [t.projectId, t.residentId],
      foreignColumns: [residents.projectId, residents.id],
    }),
    index("lot_residents_resident_idx").on(t.residentId),
  ],
);
