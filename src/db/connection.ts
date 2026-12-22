import { createPool, type Pool, type PoolConnection } from "mysql2";

import { dbTlsOptions, parseDatabaseUrl } from "./config";

/**
 * Cada conexión trabaja en UTC y en modo estricto, sin depender de la
 * configuración del servidor (en Hostinger no se controla): las fechas por
 * defecto y `now()` quedan en UTC y un valor inválido falla en vez de truncarse.
 * Detrás de ProxySQL (Layerbase), `time_zone` y `sql_mode` se rastrean por
 * conexión del cliente; `pnpm db:check:preview` lo comprueba.
 */
export const SESSION_SQL_MODE =
  "STRICT_ALL_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_ZERO_DATE,NO_ZERO_IN_DATE,NO_ENGINE_SUBSTITUTION";
export const SESSION_SQL = `SET time_zone = '+00:00', sql_mode = '${SESSION_SQL_MODE}'`;

const DEFAULT_POOL_SIZE = 5;
const MAX_POOL_SIZE = 50;

/** Espera al abrir una conexión: la base de pruebas (Layerbase) se duerme y despierta al conectar. */
export const CONNECT_TIMEOUT_MS = 30_000;
/** Intentos al abrir una conexión (el primero incluido). Una consulta nunca se repite. */
export const MAX_CONNECT_ATTEMPTS = 3;
/** Espera antes del 2.º y 3.º intento. */
const CONNECT_RETRY_DELAYS_MS = [1_000, 3_000] as const;
/** Una conexión libre más tiempo que esto se cierra: no ocupa cupo del servidor. */
const IDLE_TIMEOUT_MS = 30_000;
/** Una conexión libre más tiempo que esto se comprueba con un ping antes de entregarla. */
const PING_AFTER_IDLE_MS = 10_000;

/** Tamaño del pool: `DB_POOL_SIZE` (1 a 50) o 5. Pequeño: el servidor limita las conexiones simultáneas. */
export function poolSizeFromEnv(value: string | undefined = process.env.DB_POOL_SIZE): number {
  if (value === undefined || value.trim() === "") return DEFAULT_POOL_SIZE;
  const size = Number(value);
  if (!Number.isInteger(size) || size < 1 || size > MAX_POOL_SIZE) {
    throw new Error(`DB_POOL_SIZE debe ser un entero entre 1 y ${MAX_POOL_SIZE}.`);
  }
  return size;
}

/**
 * Errores al ABRIR una conexión que vale la pena reintentar: red, tiempo
 * agotado o servidor ocupado/dormido (1040). No se reintentan credenciales
 * malas ni fallos de TLS (`HANDSHAKE_SSL_ERROR`, certificado inválido).
 */
const RETRYABLE_CONNECT_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "PROTOCOL_CONNECTION_LOST",
  "ER_CON_COUNT_ERROR",
]);

export function isRetryableConnectError(error: unknown): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false;
  return typeof error.code === "string" && RETRYABLE_CONNECT_CODES.has(error.code);
}

type Done<C> = (error: NodeJS.ErrnoException | null, connection: C) => void;

export type AcquireOptions<C> = {
  attempts?: number;
  delaysMs?: readonly number[];
  /** Programa el siguiente intento (inyectable en las pruebas). */
  schedule?: (fn: () => void, ms: number) => void;
  /** Conexión entregada que conviene comprobar antes de usarla (lleva tiempo libre). */
  isStale?: (connection: C) => boolean;
  /** Comprueba una conexión vieja; si no responde, la descarta y avisa `false`. */
  check?: (connection: C, done: (alive: boolean) => void) => void;
};

/**
 * Obtiene una conexión del pool con reintentos limitados SOLO al abrirla:
 * `acquire` falla antes de enviar cualquier consulta, así que repetirlo es
 * seguro. Lo que pase después (una consulta que falla o una conexión que se
 * cae a mitad) no llega aquí y nunca se repite.
 *
 * Una conexión libre desde hace rato se comprueba con un ping (no es una
 * consulta); si está muerta (p. ej. el proxy la cerró mientras la función de
 * Vercel estaba suspendida) se descarta y se pide otra, sin contar intento.
 */
export function acquireWithRetry<C>(acquire: (done: Done<C>) => void, done: Done<C>, options: AcquireOptions<C> = {}): void {
  const {
    attempts = MAX_CONNECT_ATTEMPTS,
    delaysMs = CONNECT_RETRY_DELAYS_MS,
    schedule = (fn, ms) => void setTimeout(fn, ms),
    isStale = () => false,
    check,
  } = options;
  let attempt = 1;
  // Tope de conexiones viejas descartadas seguidas: cada descarte saca una del pool, así que termina.
  let discards = 0;
  const tryOnce = (): void => {
    acquire((error, connection) => {
      if (error) {
        if (attempt < attempts && isRetryableConnectError(error)) {
          const delay = delaysMs[Math.min(attempt - 1, delaysMs.length - 1)] ?? 0;
          attempt++;
          schedule(tryOnce, delay);
          return;
        }
        done(error, connection);
        return;
      }
      if (!check || !isStale(connection)) {
        done(null, connection);
        return;
      }
      check(connection, (alive) => {
        if (alive) done(null, connection);
        else if (++discards > MAX_POOL_SIZE) done(new Error("No se pudo obtener una conexión válida a la base."), connection);
        else tryOnce();
      });
    });
  };
  tryOnce();
}

type PoolOptions = {
  connectionLimit: number;
  /** Solo para las pruebas: varias sentencias por consulta. */
  multipleStatements?: boolean;
  /** `DB_TLS` por defecto (ver `dbTlsOptions`). */
  tls?: string | undefined;
};

/**
 * Pool de MariaDB para la app, las migraciones y los scripts.
 *
 * Pensado para Vercel (Fluid Compute) y un servidor con pocas conexiones (20 en
 * el plan gratuito de Layerbase): pocas por instancia (`DB_POOL_SIZE`) y las
 * libres se cierran a los 30 s. mysql2 solo cierra las inactivas si
 * `maxIdle < connectionLimit`; con `connectionLimit` 1, la libre se cierra en
 * cerca de un segundo.
 */
export function createMariaDbPool(
  uri: string,
  { connectionLimit, multipleStatements = false, tls = process.env.DB_TLS }: PoolOptions,
): Pool {
  const target = parseDatabaseUrl(uri);
  const ssl = dbTlsOptions(target.host, tls);
  const pool = createPool({
    host: target.host,
    port: target.port,
    user: target.user,
    password: target.password,
    database: target.database,
    ...(ssl ? { ssl } : {}),
    connectTimeout: CONNECT_TIMEOUT_MS,
    connectionLimit,
    maxIdle: connectionLimit - 1,
    idleTimeout: IDLE_TIMEOUT_MS,
    multipleStatements,
    // Los `Date` que no pasan por Drizzle (consultas crudas) también en UTC.
    timezone: "Z",
    charset: "utf8mb4_unicode_ci",
  });
  pool.on("connection", (connection) => {
    connection.query(SESSION_SQL, (error) => {
      // Sin la sesión en UTC no se puede seguir: se descarta la conexión.
      if (error) connection.destroy();
    });
  });

  const releasedAt = new WeakMap<PoolConnection, number>();
  pool.on("release", (connection) => releasedAt.set(connection, Date.now()));

  // `query`, `execute` y las transacciones de Drizzle (también vía `pool.promise()`)
  // piden su conexión con `this.getConnection`: aquí entra el reintento al abrir.
  const acquire = pool.getConnection.bind(pool);
  pool.getConnection = (callback) =>
    acquireWithRetry<PoolConnection>(acquire, callback, {
      isStale: (connection) => {
        const at = releasedAt.get(connection);
        return at !== undefined && Date.now() - at > PING_AFTER_IDLE_MS;
      },
      check: (connection, done) =>
        connection.ping((error) => {
          if (!error) return done(true);
          connection.destroy();
          done(false);
        }),
    });
  return pool;
}
