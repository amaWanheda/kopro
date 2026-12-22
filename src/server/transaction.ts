import "server-only";

import { is } from "drizzle-orm";
import { MySqlTransaction, type MySqlTransactionConfig } from "drizzle-orm/mysql-core";

import type { Db } from "./auth/types";
import { isRetryableTransactionError } from "./errors";

/** Intentos de una transacción ante interbloqueos (el primero incluido). */
export const MAX_TRANSACTION_ATTEMPTS = 4;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Ejecuta `work` en una transacción. MariaDB (REPEATABLE READ) revierte la
 * transacción completa ante un interbloqueo o, con `innodb_snapshot_isolation`,
 * si una fila que se quiere bloquear cambió después de la instantánea: entonces
 * se repite completa, hasta `MAX_TRANSACTION_ATTEMPTS` veces. `work` debe poder
 * repetirse: solo escribe en la base, nunca llama servicios externos.
 *
 * Dentro de otra transacción no reintenta (el error revierte la de afuera, que
 * es la que se repite): abre un punto de guardado, como `db.transaction`, con el
 * aislamiento de la de afuera.
 */
export async function inTransaction<T>(
  db: Db,
  work: (tx: Db) => Promise<T>,
  config?: MySqlTransactionConfig,
): Promise<T> {
  if (is(db, MySqlTransaction)) return db.transaction(work);
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction(work, config);
    } catch (error) {
      if (attempt >= MAX_TRANSACTION_ATTEMPTS || !isRetryableTransactionError(error)) throw error;
      // Espera corta y aleatoria para que las transacciones en conflicto no choquen otra vez.
      await sleep(5 * attempt + Math.floor(Math.random() * 20));
    }
  }
}
