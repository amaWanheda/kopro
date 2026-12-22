import { randomUUID } from "node:crypto";
import { TLSSocket } from "node:tls";
import { parseArgs } from "node:util";

import type { PoolConnection as PromisePoolConnection, RowDataPacket } from "mysql2/promise";

import { dbTlsOptions, describeTarget, isLocalHost, parseDatabaseUrl } from "@/db/config";
import { createMariaDbPool, SESSION_SQL_MODE } from "@/db/connection";
import { describeDbError, type Isolation, type Measurement, probeIsolation, type ProbeResult } from "@/db/isolation-probe";

import { previewTarget } from "./lib/preview";

/**
 * Con `--local` (`tsx --conditions=react-server --env-file=.env.local scripts/db-check.ts --local`)
 * corre contra la MariaDB local de desarrollo, para probar el propio script; allí
 * el TLS sale «FALLA» porque la base local no lo usa.
 *
 * `pnpm db:check:preview`: comprueba contra la base de pruebas (lee
 * `.env.preview.local`) lo que la app da por hecho, con la MISMA configuración
 * de conexión que la app. En Layerbase hay un ProxySQL delante de MariaDB que
 * puede repartir las consultas de una conexión entre varias del servidor
 * (multiplexado); por eso cada comprobación repite consultas y usa varias
 * conexiones.
 *
 * NO es de solo lectura: para medir el aislamiento crea una tabla propia con
 * nombre aleatorio (`db_check_…`), la cambia y la borra siempre al terminar,
 * también si algo falla. No toca ninguna tabla de la app. No muestra usuario,
 * contraseña, SQL ni datos: de los errores, solo paso, code, errno y sqlState.
 */

type Status = "ok" | "fail";
/** `required: false`: informativa, no cambia el resultado final. */
type Check = { name: string; status: Status; detail: string; required?: boolean };

/** Consultas por conexión: da ocasión al proxy de cambiar de conexión del servidor. */
const REPEAT = 5;
const LOCK_WAIT_SECONDS = 2;

async function one(conn: PromisePoolConnection, query: string, params: unknown[] = []): Promise<RowDataPacket> {
  const [rows] = await conn.query<RowDataPacket[]>(query, params);
  const row = rows[0];
  if (!row) throw new Error(`Sin resultado: ${query}`);
  return row;
}

async function checkTls(conn: PromisePoolConnection): Promise<Check> {
  // El socket del lado del cliente: es lo que cifra el tramo app → Layerbase.
  const stream: unknown = Reflect.get(conn.connection, "stream");
  const name = "TLS activo y certificado verificado";
  if (!(stream instanceof TLSSocket) || !stream.encrypted) {
    return { name, status: "fail", detail: "la conexión no va cifrada" };
  }
  if (!stream.authorized) {
    return { name, status: "fail", detail: `certificado no verificado (${String(stream.authorizationError)})` };
  }
  return { name, status: "ok", detail: `${stream.getProtocol() ?? "TLS"}, cadena y nombre del host verificados` };
}

async function checkSession(conns: PromisePoolConnection[]): Promise<Check[]> {
  const expectedModes = SESSION_SQL_MODE.split(",");
  const zoneProblems: string[] = [];
  const modeProblems: string[] = [];
  const isolations = new Set<string>();
  for (let round = 0; round < REPEAT; round++) {
    // En paralelo: varias conexiones del cliente a la vez, como en la app.
    const rows = await Promise.all(
      conns.map((conn) =>
        one(
          conn,
          `select @@session.time_zone as zone, timestampdiff(second, utc_timestamp(), now()) as offset_s,
                  @@session.sql_mode as mode, @@session.transaction_isolation as isolation`,
        ),
      ),
    );
    for (const row of rows) {
      const zone = String(row.zone);
      if (zone !== "+00:00" || Number(row.offset_s) !== 0) zoneProblems.push(`${zone} (desfase ${String(row.offset_s)} s)`);
      const modes = String(row.mode).split(",");
      const missing = expectedModes.filter((m) => !modes.includes(m));
      if (missing.length > 0) modeProblems.push(`faltan ${missing.join(", ")}`);
      isolations.add(String(row.isolation));
    }
  }
  const total = REPEAT * conns.length;
  return [
    {
      name: "UTC en cada consulta",
      status: zoneProblems.length === 0 ? "ok" : "fail",
      detail: zoneProblems.length === 0 ? `${total} consultas en +00:00` : `${zoneProblems.length}/${total} fuera de UTC: ${zoneProblems[0]}`,
    },
    {
      name: "Modo estricto en cada consulta",
      status: modeProblems.length === 0 ? "ok" : "fail",
      detail: modeProblems.length === 0 ? `${total} consultas con ${SESSION_SQL_MODE}` : `${modeProblems.length}/${total}: ${modeProblems[0]}`,
    },
    {
      // La app cuenta con REPEATABLE READ por defecto (ver src/server/transaction.ts).
      name: "Aislamiento por defecto REPEATABLE READ",
      status: isolations.size === 1 && isolations.has("REPEATABLE-READ") ? "ok" : "fail",
      detail: [...isolations].join(", "),
    },
  ];
}

const MODE_LABEL: Record<Measurement["mode"], string> = {
  control: "transacción normal",
  app: "como el ingreso (SET TRANSACTION, Drizzle)",
  session: "SET SESSION en conexión reservada",
};

function summary(m: Measurement | undefined, expected: Isolation): { ok: boolean; text: string } {
  if (!m) return { ok: false, text: "sin medir" };
  const label = MODE_LABEL[m.mode];
  if (!m.ok) return { ok: false, text: `${label}: falló al «${m.step}» tras ${m.rounds.length} ronda(s): ${m.error}` };
  const wrong = m.rounds.filter((r) => r !== expected);
  return wrong.length === 0
    ? { ok: true, text: `${label}: ${m.rounds.length}× ${expected}` }
    : { ok: false, text: `${label}: ${wrong.length}/${m.rounds.length} rondas salieron ${wrong[0]}, se esperaba ${expected}` };
}

/**
 * Aislamiento medido por comportamiento (ver `probeIsolation`): A lee, B cambia
 * y confirma, A vuelve a leer. No necesita el permiso PROCESS.
 */
function isolationChecks(result: ProbeResult): Check[] {
  if (result.setup) {
    return [
      {
        name: "Aislamiento de las transacciones",
        status: "fail",
        detail: `no se pudo «${result.setup.step}»: ${result.setup.error}`,
      },
      cleanupCheck(result),
    ];
  }
  const byMode = (mode: Measurement["mode"]) => result.measurements.find((m) => m.mode === mode);
  const control = summary(byMode("control"), "REPEATABLE READ");
  const app = summary(byMode("app"), "READ COMMITTED");
  const session = summary(byMode("session"), "READ COMMITTED");
  return [
    {
      // El control debe salir REPEATABLE READ: así se sabe que la medición distingue los niveles.
      name: "READ COMMITTED en las transacciones del ingreso",
      status: control.ok && app.ok ? "ok" : "fail",
      detail: `${app.text}; control, ${control.text}`,
    },
    {
      name: "Alternativa SET SESSION … READ COMMITTED (informativa)",
      status: session.ok ? "ok" : "fail",
      detail: session.text,
      required: false,
    },
    cleanupCheck(result),
  ];
}

function cleanupCheck(result: ProbeResult): Check {
  return result.cleanupError === null
    ? { name: "Tabla de la prueba borrada", status: "ok", detail: result.table }
    : {
        name: "Tabla de la prueba borrada",
        status: "fail",
        detail: `no se pudo borrar ${result.table} (${result.cleanupError}): bórrala a mano`,
      };
}

/** Dos conexiones: A toma el bloqueo dentro de una transacción (como la app) y B debe quedar esperando. */
async function checkNamedLock(a: PromisePoolConnection, b: PromisePoolConnection): Promise<Check> {
  const name = "GET_LOCK bloquea entre dos conexiones";
  const lock = `kopro-db-check:${randomUUID()}`;
  const key = "sha1(concat(database(), ':', ?))";
  try {
    await a.query("start transaction");
    if (Number((await one(a, `select get_lock(${key}, 0) as v`, [lock])).v) !== 1) {
      return { name, status: "fail", detail: "A no pudo tomar un bloqueo libre" };
    }
    // Consultas intermedias: si el proxy cambiara A de conexión del servidor, el bloqueo quedaría huérfano.
    for (let i = 0; i < REPEAT; i++) await a.query("select 1");

    const started = Date.now();
    const blocked = Number((await one(b, `select get_lock(${key}, ${LOCK_WAIT_SECONDS}) as v`, [lock])).v);
    const waitedMs = Date.now() - started;
    if (blocked !== 0) return { name, status: "fail", detail: "B tomó el bloqueo que tenía A" };
    if (waitedMs < LOCK_WAIT_SECONDS * 1000 - 200) {
      return { name, status: "fail", detail: `B no esperó (${waitedMs} ms)` };
    }

    // 1 solo si A sigue en la conexión del servidor dueña del bloqueo.
    const released = Number((await one(a, `select release_lock(${key}) as v`, [lock])).v);
    await a.query("commit");
    if (released !== 1) return { name, status: "fail", detail: "A ya no era dueña del bloqueo al soltarlo" };

    const acquired = Number((await one(b, `select get_lock(${key}, ${LOCK_WAIT_SECONDS}) as v`, [lock])).v);
    const releasedB = Number((await one(b, `select release_lock(${key}) as v`, [lock])).v);
    if (acquired !== 1 || releasedB !== 1) return { name, status: "fail", detail: "B no pudo tomarlo después de que A lo soltó" };
    return { name, status: "ok", detail: `B esperó ${(waitedMs / 1000).toFixed(1)} s y lo tomó cuando A lo soltó` };
  } catch (error) {
    return { name, status: "fail", detail: describeDbError(error) };
  } finally {
    await a.query("rollback").catch(() => undefined);
    await a.query(`select release_lock(${key})`, [lock]).catch(() => undefined);
    await b.query(`select release_lock(${key})`, [lock]).catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { local: { type: "boolean", default: false } } });
  let description: string;
  if (values.local) {
    const target = parseDatabaseUrl(process.env.DATABASE_URL);
    if (!isLocalHost(target.host)) throw new Error("--local solo corre contra una base local (127.0.0.1 o localhost).");
    description = describeTarget(target, dbTlsOptions(target.host));
  } else {
    description = previewTarget();
  }
  const where = values.local ? "LOCAL" : "de PRUEBAS (preview)";
  console.log(`Comprobación de la base ${where}. Crea y borra una tabla db_check_…:\n${description}\n`);
  const url = process.env.DATABASE_URL ?? "";
  const pool = createMariaDbPool(url, { connectionLimit: 3 });
  const promisePool = pool.promise();
  const checks: Check[] = [];
  try {
    const conns = await Promise.all([promisePool.getConnection(), promisePool.getConnection()]);
    const [a, b] = conns;
    try {
      checks.push(await checkTls(a));
      checks.push(...(await checkSession(conns)));
      checks.push(await checkNamedLock(a, b));
    } finally {
      for (const conn of conns) conn.release();
    }
    checks.push(...isolationChecks(await probeIsolation(pool, { rounds: REPEAT })));
  } finally {
    await promisePool.end();
  }

  const mark: Record<Status, string> = { ok: "OK    ", fail: "FALLA " };
  for (const c of checks) console.log(`${mark[c.status]}  ${c.name}: ${c.detail}`);
  const failed = checks.filter((c) => c.status !== "ok" && c.required !== false);
  if (failed.length > 0) {
    throw new Error(`\n${failed.length} comprobación(es) sin pasar. No migres hasta resolverlas.`);
  }
  console.log("\nTodo en orden: puedes migrar con pnpm db:migrate:preview.");
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    // Los errores de mysql2 pueden traer el usuario o la consulta: de ellos, solo code, errno y sqlState.
    const own = error instanceof Error && !("code" in error) && !("errno" in error) && error.cause === undefined;
    console.error(own ? error.message : `Error de la base de datos: ${describeDbError(error)}`);
    process.exit(1);
  },
);
