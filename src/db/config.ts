import { isIP } from "node:net";

import type { SslOptions } from "mysql2";

/**
 * Destino y TLS de la conexión a MariaDB, compartidos por la app, las
 * migraciones (drizzle.config.ts) y los scripts. Sin dependencias de runtime de
 * mysql2: se puede importar desde la configuración de drizzle-kit.
 */

export type DbTarget = {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
};

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const DEFAULT_PORT = 3306;

export function isLocalHost(host: string): boolean {
  return LOCAL_HOSTS.has(host.toLowerCase());
}

/**
 * Lee `DATABASE_URL` (`mysql://usuario:clave@host:puerto/base`). Sin parámetros
 * `?…`: mysql2 les daría prioridad sobre las opciones del código (p. ej. un
 * `?ssl=` desactivaría la verificación). El TLS se configura con `DB_TLS`.
 */
export function parseDatabaseUrl(url: string | undefined): DbTarget {
  if (!url) throw new Error("Falta la variable de entorno DATABASE_URL.");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("DATABASE_URL no es una URL válida.");
  }
  if (parsed.protocol !== "mysql:" && parsed.protocol !== "mariadb:") {
    throw new Error("DATABASE_URL debe apuntar a MariaDB (mysql://...).");
  }
  if (parsed.search !== "") {
    throw new Error("DATABASE_URL no debe llevar parámetros (?...): el TLS se configura con DB_TLS.");
  }
  const host = parsed.hostname.startsWith("[") ? parsed.hostname.slice(1, -1) : parsed.hostname;
  const database = decodeURIComponent(parsed.pathname.slice(1));
  if (!host || !database) throw new Error("DATABASE_URL debe incluir el host y el nombre de la base.");
  return {
    host,
    port: parsed.port ? Number(parsed.port) : DEFAULT_PORT,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database,
  };
}

/**
 * Opciones TLS según `DB_TLS` (`on`, `off` o vacía = automático):
 * - Automático: TLS en toda base que no sea local; sin TLS en 127.0.0.1/localhost.
 * - `off` solo se acepta con una base local: fuera de local el TLS es obligatorio.
 * - Con TLS el certificado siempre se verifica: la cadena contra las CA del
 *   sistema (`rejectUnauthorized`) y el nombre del host (`verifyIdentity`, que
 *   mysql2 deja apagado por defecto).
 */
export function dbTlsOptions(host: string, value: string | undefined = process.env.DB_TLS): SslOptions | undefined {
  const mode = value?.trim().toLowerCase() || "auto";
  if (mode !== "auto" && mode !== "on" && mode !== "off") {
    throw new Error("DB_TLS debe ser on, off o estar vacía.");
  }
  const local = isLocalHost(host);
  if (mode === "off" && !local) {
    throw new Error("El TLS es obligatorio con una base que no es local: DB_TLS=off solo vale para 127.0.0.1 o localhost.");
  }
  if (mode === "off" || (mode === "auto" && local)) return undefined;
  if (isIP(host) !== 0) {
    throw new Error("Con TLS, DATABASE_URL debe usar el nombre del host, no una IP: el certificado se verifica contra el nombre.");
  }
  return { rejectUnauthorized: true, verifyIdentity: true, minVersion: "TLSv1.2" };
}

/** Destino para mostrar: host, puerto, base y TLS. Nunca usuario ni contraseña. */
export function describeTarget(target: DbTarget, ssl: SslOptions | undefined): string {
  return [
    `Host: ${target.host}:${target.port}`,
    `Base: ${target.database}`,
    `TLS:  ${ssl ? "sí, con certificado y nombre del host verificados" : "no (base local)"}`,
  ].join("\n");
}
