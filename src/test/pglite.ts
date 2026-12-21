import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { fileURLToPath } from "node:url";

import * as schema from "@/db/schema";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

/** Postgres en memoria con las migraciones reales y un stub de `auth.users`. */
export async function createTestDb() {
  const pg = new PGlite();
  await pg.exec(`
    create schema auth;
    create table auth.users (id uuid primary key, email varchar(255), raw_app_meta_data jsonb);
  `);
  const db = drizzle(pg, { schema });
  await migrate(db, { migrationsFolder });
  return { pg, db };
}
