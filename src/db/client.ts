import "server-only";

import { drizzle } from "drizzle-orm/mysql2";

import { createMariaDbPool, poolSizeFromEnv } from "./connection";
import * as schema from "./schema";

function createDb() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("Falta la variable de entorno DATABASE_URL.");
  }
  const pool = createMariaDbPool(url, { connectionLimit: poolSizeFromEnv() });
  // `planetscale`: las consultas relacionales no usan LATERAL, que MariaDB no admite.
  return drizzle({ client: pool, schema, mode: "planetscale" });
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
