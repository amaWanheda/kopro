/**
 * `digest` fijo de `ForbiddenError`. En producción Next.js borra el mensaje de
 * los errores de Server Components y solo pasa el `digest` al cliente: así el
 * error.tsx del panel reconoce la falta de permiso sin revelar nada más.
 */
export const FORBIDDEN_DIGEST = "KOPRO_FORBIDDEN";

export function isForbiddenError(error: unknown): boolean {
  return error instanceof Error && "digest" in error && error.digest === FORBIDDEN_DIGEST;
}
