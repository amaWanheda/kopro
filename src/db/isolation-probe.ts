import { randomBytes } from "node:crypto";

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import type { Pool } from "mysql2";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";

/**
 * Mide el nivel de aislamiento REAL de una transacción por su comportamiento,
 * sin `information_schema.innodb_trx` (que exige el permiso PROCESS):
 *
 *   A abre la transacción y lee una fila; B la cambia y confirma; A vuelve a leer.
 *   READ COMMITTED: A ve el valor nuevo. REPEATABLE READ: A sigue viendo el anterior.
 *
 * Tres modos:
 * - `control`: transacción normal de Drizzle (la app espera REPEATABLE READ).
 * - `app`: como el ingreso (`db.transaction(work, { isolationLevel: "read committed" })`,
 *   que Drizzle traduce a `set transaction isolation level …` + `begin`).
 * - `session`: alternativa con `SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED`
 *   en una conexión reservada, que luego restaura el nivel anterior.
 *
 * Escribe solo en una tabla propia con nombre aleatorio (`db_check_…`), que se
 * borra siempre al terminar, también si algo falla.
 */

export type Isolation = "READ COMMITTED" | "REPEATABLE READ";
export type ProbeMode = "control" | "app" | "session";

export type ProbeStep =
  | "crear la tabla"
  | "reservar conexiones"
  | "leer el nivel de la sesión"
  | "cambiar el nivel de la sesión"
  | "abrir la transacción"
  | "leer (A, antes)"
  | "cambiar y confirmar (B)"
  | "leer (A, después)"
  | "confirmar la transacción"
  | "restaurar el nivel de la sesión"
  | "borrar la tabla";

export type Measurement =
  | { ok: true; mode: ProbeMode; rounds: Isolation[] }
  | { ok: false; mode: ProbeMode; rounds: Isolation[]; step: ProbeStep; error: string };

export type ProbeResult = {
  table: string;
  /** Falla al preparar la tabla: entonces no hay mediciones. */
  setup: { step: ProbeStep; error: string } | null;
  measurements: Measurement[];
  /** null: la tabla se borró. */
  cleanupError: string | null;
};

export type ProbeOptions = {
  /** Repeticiones por modo (con ProxySQL, cada una puede caer en otra conexión del servidor). */
  rounds?: number;
  /** Se llama al empezar cada paso. Para las pruebas (simular un fallo a mitad). */
  onStep?: (step: ProbeStep, mode: ProbeMode | null) => void | Promise<void>;
};

/** Error propio: su mensaje no lleva SQL ni datos, se puede mostrar. */
class ProbeError extends Error {
  override name = "ProbeError";
}

/**
 * Describe un error para mostrarlo sin credenciales, SQL ni datos: por cada
 * nivel de la cadena `cause`, el nombre y su `code`, `errno` y `sqlState`. El
 * mensaje solo se muestra en los errores propios: los de Drizzle traen la
 * consulta y sus parámetros, y los del servidor pueden traer valores.
 */
export function describeDbError(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current !== undefined && current !== null && depth < 6; depth++) {
    if (!(current instanceof Error)) {
      parts.push(`valor lanzado de tipo ${typeof current}`);
      break;
    }
    const fields: string[] = [];
    const code: unknown = Reflect.get(current, "code");
    const errno: unknown = Reflect.get(current, "errno");
    const sqlState: unknown = Reflect.get(current, "sqlState");
    if (typeof code === "string") fields.push(`code ${code}`);
    if (typeof errno === "number") fields.push(`errno ${errno}`);
    if (typeof sqlState === "string" && sqlState !== "") fields.push(`sqlState ${sqlState}`);
    if (current instanceof ProbeError) fields.push(current.message);
    parts.push(fields.length > 0 ? `${current.name} (${fields.join(", ")})` : current.name);
    current = current.cause;
  }
  if (parts.length === 0) return "sin detalle (no se lanzó ningún error)";
  return parts.join(" ← causa: ");
}

/** Nivel de `@@transaction_isolation` → SQL para restaurarlo (lista cerrada: nada del servidor va al SQL). */
const SESSION_LEVEL_SQL: Record<string, string> = {
  "READ-UNCOMMITTED": "read uncommitted",
  "READ-COMMITTED": "read committed",
  "REPEATABLE-READ": "repeatable read",
  SERIALIZABLE: "serializable",
};

const isolationFor = (before: number, after: number): Isolation => {
  if (after === before + 1) return "READ COMMITTED";
  if (after === before) return "REPEATABLE READ";
  throw new ProbeError(`la segunda lectura no cuadra con ningún nivel (${before} → ${after})`);
};

async function readSessionLevel(conn: PoolConnection): Promise<string> {
  const [rows] = await conn.query<RowDataPacket[]>("select @@session.transaction_isolation as level");
  return String(rows[0]?.level);
}

export async function probeIsolation(pool: Pool, { rounds = 3, onStep }: ProbeOptions = {}): Promise<ProbeResult> {
  const table = `db_check_${randomBytes(8).toString("hex")}`;
  const quoted = `\`${table}\``;
  const promisePool = pool.promise();
  // El pool directo, no `drizzle({ client: pool, mode })`: drizzle-orm 0.45.4 (`isConfig`)
  // no reconoce ese objeto como configuración si no lleva `schema`, lo toma como cliente y
  // falla con «client.query is not a function». Las transacciones no dependen del esquema.
  const db = drizzle(pool);
  const result: ProbeResult = { table, setup: null, measurements: [], cleanupError: null };

  let step: ProbeStep = "crear la tabla";
  const enter = async (next: ProbeStep, mode: ProbeMode | null) => {
    step = next;
    await onStep?.(next, mode);
  };

  /** A lee, B cambia y confirma, A vuelve a leer. `readA` corre dentro de la transacción de A. */
  const observe = async (mode: ProbeMode, readA: () => Promise<number>, b: PoolConnection): Promise<Isolation> => {
    await enter("leer (A, antes)", mode);
    const before = await readA();
    await enter("cambiar y confirmar (B)", mode);
    await b.query("start transaction");
    await b.query(`update ${quoted} set v = v + 1 where id = 1`);
    await b.query("commit");
    await enter("leer (A, después)", mode);
    const after = await readA();
    await enter("confirmar la transacción", mode);
    return isolationFor(before, after);
  };

  const valueOf = (rows: unknown): number => {
    const first: unknown = Array.isArray(rows) ? rows[0] : undefined;
    const v: unknown = first && typeof first === "object" ? Reflect.get(first, "v") : undefined;
    if (typeof v !== "number") throw new ProbeError("la fila de prueba no apareció");
    return v;
  };

  /** Una ronda con Drizzle, como la app (`control` sin nivel; `app` con READ COMMITTED). */
  const drizzleRound = async (mode: "control" | "app"): Promise<Isolation> => {
    await enter("reservar conexiones", mode);
    const b = await promisePool.getConnection();
    try {
      await enter("abrir la transacción", mode);
      return await db.transaction(
        async (tx) => {
          const readA = async () => {
            const result: unknown = await tx.execute(sql.raw(`select v from ${quoted} where id = 1`));
            return valueOf(Array.isArray(result) ? result[0] : undefined);
          };
          return observe(mode, readA, b);
        },
        mode === "app" ? { isolationLevel: "read committed" } : undefined,
      );
    } catch (error) {
      await b.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      b.release();
    }
  };

  /** Una ronda con SET SESSION en una conexión reservada, restaurando el nivel anterior. */
  const sessionRound = async (): Promise<Isolation> => {
    await enter("reservar conexiones", "session");
    const a = await promisePool.getConnection();
    let b: PoolConnection | undefined;
    let restoreSql: string | undefined;
    let outcome: { ok: true; isolation: Isolation } | { ok: false; error: unknown; step: ProbeStep };
    try {
      b = await promisePool.getConnection();
      await enter("leer el nivel de la sesión", "session");
      const previous = await readSessionLevel(a);
      restoreSql = SESSION_LEVEL_SQL[previous];
      if (!restoreSql) throw new ProbeError("nivel de sesión desconocido: no se podría restaurar");
      await enter("cambiar el nivel de la sesión", "session");
      await a.query("set session transaction isolation level read committed");
      await enter("abrir la transacción", "session");
      await a.query("start transaction");
      const readA = async () => {
        const [rows] = await a.query<RowDataPacket[]>(`select v from ${quoted} where id = 1`);
        return valueOf(rows);
      };
      const isolation = await observe("session", readA, b);
      await a.query("commit");
      outcome = { ok: true, isolation };
    } catch (error) {
      outcome = { ok: false, error, step };
      await a.query("rollback").catch(() => undefined);
      await b?.query("rollback").catch(() => undefined);
    }
    b?.release();

    // Restaurar el nivel; si no se puede comprobar, la conexión se destruye: nunca vuelve al pool cambiada.
    let restored = false;
    if (restoreSql) {
      try {
        await enter("restaurar el nivel de la sesión", "session");
        await a.query(`set session transaction isolation level ${restoreSql}`);
        const now = await readSessionLevel(a);
        if (SESSION_LEVEL_SQL[now] !== restoreSql) throw new ProbeError(`el nivel quedó en ${now}`);
        restored = true;
      } catch (error) {
        if (outcome.ok) outcome = { ok: false, error, step: "restaurar el nivel de la sesión" };
      }
    } else {
      restored = true; // no se llegó a cambiar
    }
    if (restored) a.release();
    else a.destroy();

    if (outcome.ok) return outcome.isolation;
    step = outcome.step;
    throw outcome.error;
  };

  try {
    await enter("crear la tabla", null);
    await promisePool.query(`create table ${quoted} (id int primary key, v int not null) engine = InnoDB`);
    await promisePool.query(`insert into ${quoted} (id, v) values (1, 0)`);
  } catch (error) {
    result.setup = { step, error: describeDbError(error) };
  }

  if (!result.setup) {
    for (const mode of ["control", "app", "session"] as const) {
      const seen: Isolation[] = [];
      let failure: { step: ProbeStep; error: string } | null = null;
      for (let i = 0; i < rounds && !failure; i++) {
        try {
          seen.push(mode === "session" ? await sessionRound() : await drizzleRound(mode));
        } catch (error) {
          failure = { step, error: describeDbError(error) };
        }
      }
      result.measurements.push(failure ? { ok: false, mode, rounds: seen, ...failure } : { ok: true, mode, rounds: seen });
    }
  }

  // Siempre, también si algo falló. Conexión propia con espera de bloqueos acotada
  // (si quedara una transacción abierta, el `drop` no espera indefinidamente) y que
  // se destruye después: su ajuste de sesión no vuelve al pool.
  let dropConn: PoolConnection | undefined;
  try {
    dropConn = await promisePool.getConnection();
    await dropConn.query("set session lock_wait_timeout = 15");
    await dropConn.query(`drop table if exists ${quoted}`);
  } catch (error) {
    result.cleanupError = describeDbError(error);
  } finally {
    dropConn?.destroy();
  }
  return result;
}
