import { existsSync } from "node:fs";

import { defineConfig } from "drizzle-kit";

// drizzle-kit no lee `.env.local`. Las variables ya definidas en el entorno tienen prioridad.
if (existsSync(".env.local")) process.loadEnvFile(".env.local");

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema/index.ts",
  out: "./drizzle",
  // Supabase: no tocar los esquemas que administra (auth, storage, ...).
  schemaFilter: ["public"],
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "",
  },
  strict: true,
  verbose: true,
});
