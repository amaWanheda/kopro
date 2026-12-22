import { existsSync } from "node:fs";

import { defineConfig } from "drizzle-kit";

import { dbTlsOptions, parseDatabaseUrl } from "./src/db/config";

// drizzle-kit no lee `.env.local`. Las variables ya definidas en el entorno tienen prioridad.
if (existsSync(".env.local")) process.loadEnvFile(".env.local");

/**
 * Mismas reglas de destino y TLS que la app (`DB_TLS`). drizzle-kit descarta
 * `verifyIdentity` al validar las credenciales (no comprobaría el nombre del
 * host), así que solo se conecta a la base local sin TLS. Una base remota se
 * migra con `pnpm db:migrate:preview`, que usa el pool de la app.
 * Sin DATABASE_URL, `drizzle-kit generate` funciona igual (no se conecta).
 */
function dbCredentials() {
  const url = process.env.DATABASE_URL;
  if (!url) return { url: "" };
  const { host, port, user, password, database } = parseDatabaseUrl(url);
  if (dbTlsOptions(host)) {
    throw new Error("drizzle-kit solo se conecta a la base local sin TLS. Para la base de pruebas usa pnpm db:migrate:preview.");
  }
  return { host, port, database, ...(user ? { user } : {}), ...(password ? { password } : {}) };
}

export default defineConfig({
  // MariaDB usa el dialecto mysql de Drizzle.
  dialect: "mysql",
  schema: "./src/db/schema/index.ts",
  out: "./drizzle",
  dbCredentials: dbCredentials(),
  strict: true,
  verbose: true,
});
