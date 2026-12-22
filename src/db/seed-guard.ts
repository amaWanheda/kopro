import { isLocalHost, parseDatabaseUrl } from "./config";

/**
 * - `local`: base de desarrollo en 127.0.0.1/localhost. Crea un superadmin de
 *   prueba y muestra su contraseña.
 * - `preview`: base de pruebas remota (Vercel + Layerbase), solo con datos
 *   ficticios. No crea superadmin ni muestra contraseñas.
 */
export type SeedMode = "local" | "preview";

/** Variable explícita, solo en `.env.preview.local`, que permite sembrar (y vaciar) la base de pruebas. */
export const SEED_PREVIEW_FLAG = "SEED_ALLOW_PREVIEW";

type SeedEnv = Partial<Record<"NODE_ENV" | "VERCEL_ENV" | "DATABASE_URL" | typeof SEED_PREVIEW_FLAG, string>>;

/**
 * El seed vacía todas las tablas. Nunca en producción. Fuera de local solo con
 * `pnpm db:seed:preview` (`preview`) y con `SEED_ALLOW_PREVIEW=true`.
 */
export function seedMode(env: SeedEnv, preview: boolean): SeedMode {
  if (env.NODE_ENV === "production" || env.VERCEL_ENV === "production") {
    throw new Error("El seed nunca corre en producción.");
  }
  const local = isLocalHost(parseDatabaseUrl(env.DATABASE_URL).host);
  if (!preview) {
    if (!local) {
      throw new Error("db:seed solo corre contra una base local (127.0.0.1 o localhost): borra todos los datos.");
    }
    return "local";
  }
  if (local) {
    throw new Error("db:seed:preview es para la base de pruebas remota, pero DATABASE_URL apunta a una base local.");
  }
  if (env[SEED_PREVIEW_FLAG] !== "true") {
    throw new Error(
      `db:seed:preview borra todos los datos de la base de pruebas: define ${SEED_PREVIEW_FLAG}=true en .env.preview.local para permitirlo.`,
    );
  }
  return "preview";
}
