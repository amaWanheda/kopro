import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { authUsers } from "drizzle-orm/supabase";

import { DATA_CONSENT_CHANNELS } from "../../config/consent";

import { projects } from "./projects";
import { lots } from "./lots";

/** Medio por el que el residente autorizó el tratamiento de sus datos. */
export const dataConsentChannel = pgEnum("data_consent_channel", DATA_CONSENT_CHANNELS);

/**
 * Residente (propietario o arrendatario). Ley 1581: solo datos mínimos.
 * La cédula NO se guarda en claro: `documentHash` es un HMAC-SHA256 (hex)
 * con un secreto del servidor, para buscar al residente en el ingreso.
 */
export const residents = pgTable(
  "residents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    /** Usuario de Supabase Auth, cuando ya ingresó al portal. */
    authUserId: uuid("auth_user_id").references(() => authUsers.id),
    fullName: text("full_name").notNull(),
    documentHash: text("document_hash").notNull(),
    /** Últimos 4 dígitos, solo para mostrar (`•••• 4050`). */
    documentLast4: text("document_last4").notNull(),
    /** Celular en formato E.164 (`+573001234567`). Opcional. */
    phone: text("phone"),
    email: text("email"),
    /** Autorización de tratamiento de datos (Ley 1581). */
    dataConsentAt: timestamp("data_consent_at", { withTimezone: true }),
    dataConsentVersion: text("data_consent_version"),
    dataConsentChannel: dataConsentChannel("data_consent_channel"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * Baja lógica: la fila nunca se borra (sus pagos, cuotas y ajustes siguen
     * enlazados). Dado de baja no sale en listas ni importación ni ingresa al portal.
     */
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /** Quién lo dio de baja (usuario de administración). */
    deletedBy: uuid("deleted_by").references(() => authUsers.id),
  },
  (t) => [
    // Únicos solo entre activos: la misma persona puede volver tras una baja.
    uniqueIndex("residents_project_document_unique")
      .on(t.projectId, t.documentHash)
      .where(sql`${t.deletedAt} is null`),
    uniqueIndex("residents_auth_user_id_unique")
      .on(t.authUserId)
      .where(sql`${t.deletedAt} is null`),
    check(
      "residents_deleted_complete",
      sql`(${t.deletedAt} is null) = (${t.deletedBy} is null)`,
    ),
    unique("residents_project_id_unique").on(t.projectId, t.id),
    check("residents_full_name_not_empty", sql`length(trim(${t.fullName})) > 0`),
    check("residents_document_hash_format", sql`${t.documentHash} ~ '^[0-9a-f]{64}$'`),
    check("residents_document_last4_format", sql`${t.documentLast4} ~ '^[0-9]{4}$'`),
    check("residents_phone_e164", sql`${t.phone} ~ '^\\+[1-9][0-9]{7,14}$'`),
    check(
      "residents_consent_complete",
      sql`(${t.dataConsentAt} is null) = (${t.dataConsentVersion} is null)
        and (${t.dataConsentAt} is null) = (${t.dataConsentChannel} is null)`,
    ),
  ],
).enableRLS();

export const residentRelation = pgEnum("resident_relation", ["owner", "tenant"]);

/** Qué residente tiene cada lote: como máximo uno por lote; un residente puede tener varios. */
export const lotResidents = pgTable(
  "lot_residents",
  {
    projectId: uuid("project_id").notNull(),
    lotId: uuid("lot_id").notNull(),
    residentId: uuid("resident_id").notNull(),
    relation: residentRelation("relation").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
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
).enableRLS();
