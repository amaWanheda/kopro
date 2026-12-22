import "server-only";

import { sql } from "drizzle-orm";

import type { Db } from "./auth/types";

/** Segundos que se espera un bloqueo antes de fallar. */
const LOCK_TIMEOUT_SECONDS = 10;

/** Fila de una consulta cruda de mysql2 (`execute` devuelve `[filas, campos]`). */
function firstRow(result: unknown): Record<string, unknown> | undefined {
  const rows: unknown = Array.isArray(result) ? result[0] : undefined;
  return Array.isArray(rows) ? (rows[0] as Record<string, unknown> | undefined) : undefined;
}

/**
 * Bloqueo con nombre de MariaDB (`GET_LOCK`), el equivalente de
 * `pg_advisory_xact_lock`: serializa a quienes usan el mismo nombre en todos los
 * procesos. Es del servidor completo, así que el nombre se liga a la base
 * (`sha1(database():nombre)`, dentro del límite de 64 caracteres).
 *
 * Va DENTRO de una transacción abierta (`tx`): `GET_LOCK` pertenece a la
 * conexión, que la transacción mantiene fija. Se toman en orden (sin
 * interbloqueos entre quienes piden varios) y se liberan al terminar `work`,
 * antes del `commit`: quien entra después debe leer con bloqueo (`for update`)
 * lo que la transacción anterior acaba de escribir, para esperar su `commit`.
 */
export async function withNamedLocks<T>(tx: Db, names: readonly string[], work: () => Promise<T>): Promise<T> {
  const ordered = [...new Set(names)].sort();
  const held: string[] = [];
  const release = async () => {
    for (const name of held.reverse()) {
      await tx.execute(sql`select release_lock(sha1(concat(database(), ':', ${name})))`);
    }
  };
  let result: T;
  try {
    for (const name of ordered) {
      const acquired = await tx.execute(
        sql`select get_lock(sha1(concat(database(), ':', ${name})), ${LOCK_TIMEOUT_SECONDS}) as acquired`,
      );
      // 1: tomado; 0: se agotó la espera; null: error.
      if (Number(firstRow(acquired)?.acquired) !== 1) {
        throw new Error("No se pudo tomar el bloqueo a tiempo. Intenta de nuevo.");
      }
      held.push(name);
    }
    result = await work();
  } catch (error) {
    // El error original manda (p. ej. un interbloqueo que se reintenta): uno al liberar no lo tapa.
    // Si la conexión murió, MariaDB ya soltó sus bloqueos.
    await release().catch(() => undefined);
    throw error;
  }
  await release();
  return result;
}
