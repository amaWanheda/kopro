import "server-only";

import { ConfigError } from "./auth/env";
import { AuthProviderError } from "./auth/supabase";

/** Error con un mensaje pensado para mostrarse en pantalla (sin datos personales). */
export class UserError extends Error {
  constructor(
    message: string,
    public readonly field?: string,
  ) {
    super(message);
    this.name = "UserError";
  }
}

/** Drizzle envuelve el error de Postgres en `cause`. */
function postgresError(error: unknown): { code: string; constraint: string | null } | null {
  const source = error instanceof Error && error.cause ? error.cause : error;
  if (typeof source !== "object" || source === null) return null;
  if (!("code" in source) || typeof source.code !== "string") return null;
  // postgres.js usa `constraint_name`; PGlite (pruebas), `constraint`.
  const constraint =
    "constraint_name" in source && typeof source.constraint_name === "string"
      ? source.constraint_name
      : "constraint" in source && typeof source.constraint === "string"
        ? source.constraint
        : null;
  return { code: source.code, constraint };
}

/** Nombre de la restricción única que se violó, o null si fue otro error. */
export function uniqueViolation(error: unknown): string | null {
  const pg = postgresError(error);
  return pg?.code === "23505" ? pg.constraint : null;
}

/**
 * Detalle de un error para los logs, sin datos personales: de Postgres solo el
 * código SQLSTATE y la restricción; de Supabase Auth y de la configuración, su
 * mensaje (sin datos personales); de lo demás, solo el tipo.
 */
export function safeErrorDetail(error: unknown): string {
  if (error instanceof AuthProviderError || error instanceof ConfigError) {
    return `${error.name}: ${error.message}`;
  }
  const name = error instanceof Error ? error.name : typeof error;
  const pg = postgresError(error);
  if (!pg) return name;
  return `${name} (postgres ${pg.code}${pg.constraint ? `, ${pg.constraint}` : ""})`;
}
