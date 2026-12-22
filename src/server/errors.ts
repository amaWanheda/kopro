import "server-only";

import { ConfigError } from "./auth/env";
import { MailNotConfiguredError } from "./mail";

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

/** Códigos (`errno`) de MariaDB que el servidor distingue. */
export const MARIADB_ERRNO = {
  /** Valor duplicado en un índice único. */
  duplicateEntry: 1062,
  /** Llave foránea: la fila referida no existe (insertar o actualizar la hija). */
  noReferencedRow: 1452,
  /** Llave foránea: la fila tiene hijas (borrar o actualizar la madre). */
  rowIsReferenced: 1451,
  /** Restricción `check` incumplida. */
  checkFailed: 4025,
  /** `SIGNAL` de un trigger (SQLSTATE 45000). */
  signal: 1644,
  /** Interbloqueo: InnoDB revirtió la transacción completa. */
  deadlock: 1213,
  /** Tiempo de espera de un bloqueo agotado. */
  lockWaitTimeout: 1205,
  /**
   * `innodb_snapshot_isolation` (activo por defecto desde 11.6): la fila que la
   * transacción quiere bloquear cambió después de su instantánea. Se reintenta.
   */
  recordChanged: 1020,
} as const;

type MariaDbError = { errno: number; sqlState: string | null; constraint: string | null };

/** Nombre de la restricción o índice, sacado del mensaje del servidor (nunca los valores). */
function constraintName(errno: number, message: string): string | null {
  if (errno === MARIADB_ERRNO.duplicateEntry) {
    // "Duplicate entry '…' for key 'nombre'" (MySQL 8 antepone la tabla: 'tabla.nombre').
    const key = /for key '([^']+)'$/.exec(message)?.[1];
    return key ? (key.split(".").pop() ?? null) : null;
  }
  // FK: "… CONSTRAINT `nombre` FOREIGN KEY …"; check: "CONSTRAINT `nombre` failed for …".
  return /CONSTRAINT `([^`]+)`/.exec(message)?.[1] ?? null;
}

/**
 * Error del driver de MariaDB (mysql2), aunque llegue envuelto: Drizzle lo pone
 * en `cause` (`DrizzleQueryError`). Null si no es un error de la base.
 */
export function mariadbError(error: unknown): MariaDbError | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && typeof current === "object" && current !== null; depth++) {
    if ("errno" in current && typeof current.errno === "number" && "sqlMessage" in current) {
      const message = typeof current.sqlMessage === "string" ? current.sqlMessage : "";
      const sqlState = "sqlState" in current && typeof current.sqlState === "string" ? current.sqlState : null;
      return { errno: current.errno, sqlState, constraint: constraintName(current.errno, message) };
    }
    current = "cause" in current ? current.cause : null;
  }
  return null;
}

/** Nombre del índice único que se violó, o null si fue otro error. */
export function uniqueViolation(error: unknown): string | null {
  const db = mariadbError(error);
  return db?.errno === MARIADB_ERRNO.duplicateEntry ? db.constraint : null;
}

/**
 * Ejecuta una inserción y devuelve false si chocó con el índice único
 * `constraint` (ya existía): el equivalente de `on conflict do nothing`. MariaDB
 * revierte solo esa sentencia, no la transacción. Cualquier otro error (otro
 * único, llave foránea, `check`, trigger) se lanza: nunca se ignora en silencio.
 */
export async function insertUnlessDuplicate(constraint: string, insert: () => Promise<unknown>): Promise<boolean> {
  try {
    await insert();
    return true;
  } catch (error) {
    if (uniqueViolation(error) === constraint) return false;
    throw error;
  }
}

/** El error se resuelve repitiendo la transacción completa (interbloqueo o fila cambiada). */
export function isRetryableTransactionError(error: unknown): boolean {
  const errno = mariadbError(error)?.errno;
  return errno === MARIADB_ERRNO.deadlock || errno === MARIADB_ERRNO.recordChanged;
}

/**
 * Detalle de un error para los logs, sin datos personales: de MariaDB solo el
 * código y la restricción (el mensaje de un duplicado trae los valores); de
 * la configuración y del correo sin proveedor, su mensaje (sin datos personales); de
 * lo demás, solo el tipo.
 */
export function safeErrorDetail(error: unknown): string {
  if (error instanceof ConfigError || error instanceof MailNotConfiguredError) {
    return `${error.name}: ${error.message}`;
  }
  const name = error instanceof Error ? error.name : typeof error;
  const db = mariadbError(error);
  if (!db) return name;
  return `${name} (mariadb ${db.errno}${db.sqlState ? `/${db.sqlState}` : ""}${db.constraint ? `, ${db.constraint}` : ""})`;
}
