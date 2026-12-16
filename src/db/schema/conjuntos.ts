import { sql } from "drizzle-orm";
import { check, pgEnum, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { MODULE_KEYS } from "../../config/modules";

/** Copropiedad (conjunto). Raíz del aislamiento multi-conjunto. */
export const conjuntos = pgTable(
  "conjuntos",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    /** NIT sin dígito de verificación ni puntos. */
    nit: text("nit").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("conjuntos_name_not_empty", sql`length(trim(${t.name})) > 0`),
    check("conjuntos_nit_format", sql`${t.nit} ~ '^[0-9]{6,15}$'`),
  ],
).enableRLS();

export const moduleKey = pgEnum("module_key", MODULE_KEYS);

/** Módulos contratados por conjunto (feature flags). */
export const conjuntoModules = pgTable(
  "conjunto_modules",
  {
    conjuntoId: uuid("conjunto_id")
      .notNull()
      .references(() => conjuntos.id),
    module: moduleKey("module").notNull(),
    enabledAt: timestamp("enabled_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.conjuntoId, t.module] })],
).enableRLS();
