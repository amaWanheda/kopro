import "server-only";

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "./schema";

function createDb() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("Falta la variable de entorno DATABASE_URL.");
  }
  // Pooler de Supabase en modo transacción: sin sentencias preparadas.
  return drizzle(postgres(url, { prepare: false }), { schema });
}

let instance: ReturnType<typeof createDb> | null = null;

/**
 * Conexión perezosa: se crea en la primera consulta, no al importar, para que
 * `next build` no exija DATABASE_URL al recolectar las rutas.
 */
export function getDb() {
  instance ??= createDb();
  return instance;
}
