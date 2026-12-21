import "server-only";

import { and, count, eq, gt, inArray, lte, sql } from "drizzle-orm";

import { loginAttempts, type loginAttemptScope } from "@/db/schema";

import { hmacHex } from "./crypto";
import type { Db } from "./types";

type Scope = (typeof loginAttemptScope.enumValues)[number];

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
 * ids, o null si ya se alcanzó el límite. El candado por clave hace que los
 * intentos en paralelo no se salten el máximo. Si los datos resultan correctos,
 * llama a `releaseAttempt`.
 */
export async function reserveAttempt(
  deps: LoginDeps,
  keys: readonly AttemptKey[],
): Promise<string[] | null> {
  const now = deps.now();
  const cutoff = new Date(now.getTime() - deps.limits.windowMinutes * 60_000);
  const rows = keys
    .map(({ scope, value }) => ({
      scope,
      keyHash: hmacHex(deps.secret, `attempt:${scope}:${value}`),
      createdAt: now,
    }))
    // Siempre en el mismo orden, para que dos intentos no se bloqueen entre sí.
    .sort((a, b) => a.keyHash.localeCompare(b.keyHash));

  return deps.db.transaction(async (tx) => {
    for (const row of rows) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${row.keyHash}, 0))`);
    }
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
        );
      const max = scope.endsWith("_ip") ? deps.limits.maxPerIp : deps.limits.maxPerTarget;
      if ((recent?.total ?? 0) >= max) return null;
    }

    // Limpieza por tandas: no se guardan intentos más allá de la ventana.
    const expired = tx
      .select({ id: loginAttempts.id })
      .from(loginAttempts)
      .where(lte(loginAttempts.createdAt, cutoff))
      .limit(100)
      .for("update", { skipLocked: true });
    await tx.delete(loginAttempts).where(inArray(loginAttempts.id, expired));

    const inserted = await tx.insert(loginAttempts).values(rows).returning({ id: loginAttempts.id });
    return inserted.map((r) => r.id);
  });
}

/**
 * Los datos eran correctos: el intento no cuenta como fallido. Solo borra el
 * propio, para que un ingreso válido no reinicie los fallos de esa IP.
 */
export async function releaseAttempt(deps: LoginDeps, ids: readonly string[]): Promise<void> {
  await deps.db.delete(loginAttempts).where(inArray(loginAttempts.id, [...ids]));
}
