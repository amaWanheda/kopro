import "server-only";

import { and, count, eq, gt, inArray, lte } from "drizzle-orm";

import { loginAttempts, type LOGIN_ATTEMPT_SCOPES } from "@/db/schema";

import { withNamedLocks } from "../named-lock";
import { inTransaction } from "../transaction";

import { hmacHex } from "./crypto";
import type { Db } from "./types";

type Scope = (typeof LOGIN_ATTEMPT_SCOPES)[number];

export type AttemptLimits = {
  windowMinutes: number;
  /** Máximo de fallos por IP dentro de la ventana. */
  maxPerIp: number;
  /** Máximo de fallos por lote (residente) o por usuario (administración). */
  maxPerTarget: number;
};

export type LoginDeps = {
  db: Db;
  /** Secreto del HMAC de la cédula y de las claves de los intentos. */
  secret: string;
  limits: AttemptLimits;
  /** Inyectable para las pruebas. */
  now: () => Date;
};

export type AttemptKey = { scope: Scope; value: string };

/**
 * Registra el intento como fallido ANTES de comprobar los datos y devuelve sus
 * ids, o null si ya se alcanzó el límite. Un bloqueo con nombre por clave hace
 * que los intentos en paralelo no se salten el máximo: el siguiente cuenta con
 * `for update` (lectura actual), así que espera el `commit` del anterior y ve
 * sus filas. READ COMMITTED: sin bloqueos de huecos, que harían chocar las
 * inserciones de claves vecinas. Si los datos resultan correctos, llama a
 * `releaseAttempt`.
 */
export async function reserveAttempt(
  deps: LoginDeps,
  keys: readonly AttemptKey[],
): Promise<string[] | null> {
  const now = deps.now();
  const cutoff = new Date(now.getTime() - deps.limits.windowMinutes * 60_000);
  const rows = keys.map(({ scope, value }) => ({
    id: crypto.randomUUID(),
    scope,
    keyHash: hmacHex(deps.secret, `attempt:${scope}:${value}`),
    createdAt: now,
  }));

  return inTransaction(
    deps.db,
    (tx) =>
      withNamedLocks(
        tx,
        rows.map((row) => `attempt:${row.scope}:${row.keyHash}`),
        async () => {
          for (const { scope, keyHash } of rows) {
            const [recent] = await tx
              .select({ total: count() })
              .from(loginAttempts)
              .where(
                and(
                  eq(loginAttempts.scope, scope),
                  eq(loginAttempts.keyHash, keyHash),
                  gt(loginAttempts.createdAt, cutoff),
                ),
              )
              .for("update");
            const max = scope.endsWith("_ip") ? deps.limits.maxPerIp : deps.limits.maxPerTarget;
            if (Number(recent?.total ?? 0) >= max) return null;
          }

          // Limpieza por tandas: no se guardan intentos más allá de la ventana. Las filas
          // que otro está borrando se saltan (MariaDB no deja `limit` en un `in (subconsulta)`).
          const expired = await tx
            .select({ id: loginAttempts.id })
            .from(loginAttempts)
            .where(lte(loginAttempts.createdAt, cutoff))
            .limit(100)
            .for("update", { skipLocked: true });
          if (expired.length > 0) {
            await tx.delete(loginAttempts).where(
              inArray(
                loginAttempts.id,
                expired.map((r) => r.id),
              ),
            );
          }

          await tx.insert(loginAttempts).values(rows);
          return rows.map((r) => r.id);
        },
      ),
    { isolationLevel: "read committed" },
  );
}

/**
 * Los datos eran correctos: el intento no cuenta como fallido. Solo borra el
 * propio, para que un ingreso válido no reinicie los fallos de esa IP.
 */
export async function releaseAttempt(deps: LoginDeps, ids: readonly string[]): Promise<void> {
  await deps.db.delete(loginAttempts).where(inArray(loginAttempts.id, [...ids]));
}
