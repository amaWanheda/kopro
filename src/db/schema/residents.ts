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
  uuid,
} from "drizzle-orm/pg-core";
import { authUsers } from "drizzle-orm/supabase";

import { conjuntos } from "./conjuntos";
import { units } from "./units";

/**
 * Residente (propietario o arrendatario). Ley 1581: solo datos mínimos.
 * La cédula NO se guarda en claro: `documentHash` es un HMAC-SHA256 (hex)
 * con un secreto del servidor, para buscar al residente en el ingreso.
 */
export const residents = pgTable(
  "residents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conjuntoId: uuid("conjunto_id")
      .notNull()
      .references(() => conjuntos.id),
    /** Usuario de Supabase Auth, cuando ya ingresó al portal. */
    authUserId: uuid("auth_user_id")
      .unique()
      .references(() => authUsers.id),
    fullName: text("full_name").notNull(),
    documentHash: text("document_hash").notNull(),
    /** Últimos 4 dígitos, solo para mostrar (`•••• 4050`). */
    documentLast4: text("document_last4").notNull(),
    /** Celular en formato E.164 (`+573001234567`) para el código por WhatsApp. */
    phone: text("phone").notNull(),
    email: text("email"),
    /** Autorización de tratamiento de datos (Ley 1581). */
    dataConsentAt: timestamp("data_consent_at", { withTimezone: true }),
    dataConsentVersion: text("data_consent_version"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("residents_conjunto_document_unique").on(t.conjuntoId, t.documentHash),
    unique("residents_conjunto_id_unique").on(t.conjuntoId, t.id),
    check("residents_full_name_not_empty", sql`length(trim(${t.fullName})) > 0`),
    check("residents_document_hash_format", sql`${t.documentHash} ~ '^[0-9a-f]{64}$'`),
    check("residents_document_last4_format", sql`${t.documentLast4} ~ '^[0-9]{4}$'`),
    check("residents_phone_e164", sql`${t.phone} ~ '^\\+[1-9][0-9]{7,14}$'`),
    check(
      "residents_consent_complete",
      sql`(${t.dataConsentAt} is null) = (${t.dataConsentVersion} is null)`,
    ),
  ],
).enableRLS();

export const residentRelation = pgEnum("resident_relation", ["owner", "tenant"]);

/** Qué residentes están asociados a qué unidad. */
export const unitResidents = pgTable(
  "unit_residents",
  {
    conjuntoId: uuid("conjunto_id").notNull(),
    unitId: uuid("unit_id").notNull(),
    residentId: uuid("resident_id").notNull(),
    relation: residentRelation("relation").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.unitId, t.residentId] }),
    foreignKey({
      name: "unit_residents_unit_fk",
      columns: [t.conjuntoId, t.unitId],
      foreignColumns: [units.conjuntoId, units.id],
    }),
    foreignKey({
      name: "unit_residents_resident_fk",
      columns: [t.conjuntoId, t.residentId],
      foreignColumns: [residents.conjuntoId, residents.id],
    }),
    index("unit_residents_resident_idx").on(t.residentId),
  ],
).enableRLS();
