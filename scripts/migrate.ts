import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { migrate } from "drizzle-orm/mysql2/migrator";

import { getDb } from "@/db/client";
import { safeErrorDetail } from "@/server/errors";

import { confirmPreview } from "./lib/preview";

/**
 * Migraciones de la base de pruebas (`pnpm db:migrate:preview`, lee
 * `.env.preview.local`). Usa el mismo pool que la app: TLS verificado, 30 s para
 * conectar (la base puede estar dormida) y reintento solo al abrir la conexión.
 * Mismo registro que `drizzle-kit migrate` (`__drizzle_migrations`).
 * En local se sigue usando `pnpm db:migrate`.
 */
const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { preview: { type: "boolean", default: false } } });
  if (!values.preview) throw new Error("Uso: pnpm db:migrate:preview (en local, pnpm db:migrate).");
  await confirmPreview("Aplicar las migraciones pendientes");
  await migrate(getDb(), { migrationsFolder });
  console.log("Migraciones aplicadas.");
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    // Los errores de mysql2 pueden traer el usuario o la consulta: de ellos, solo el código.
    if (error instanceof Error && !("code" in error) && error.cause === undefined) {
      console.error(error.message);
    } else {
      const code = error instanceof Error && "code" in error ? ` ${String(error.code)}` : "";
      console.error(`La base de datos rechazó la migración: ${safeErrorDetail(error)}${code}.`);
    }
    process.exit(1);
  },
);
