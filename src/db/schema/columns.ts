import { sql } from "drizzle-orm";
import { char, customType, datetime } from "drizzle-orm/mysql-core";

/** Columnas comunes del esquema MariaDB. */

/** UUID como `char(36)`. */
export const uuid = (name: string) => char(name, { length: 36 });

/** Llave primaria UUID generada en la app (`crypto.randomUUID`), nunca en la base. */
export const id = () =>
  uuid("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());

/** Fecha y hora en UTC con milisegundos. Drizzle escribe y lee el `Date` en UTC. */
export const utcDatetime = (name: string) => datetime(name, { mode: "date", fsp: 3 });

/** Momento de creación en UTC, independiente de la zona horaria de la sesión. */
export const utcNow = sql`(utc_timestamp(3))`;

/**
 * JSON que siempre se lee como objeto. En MariaDB `json` es un alias de `longtext`
 * con `json_valid`: según la versión del servidor (metadatos de JSON desde 10.5)
 * el driver lo entrega como objeto o como texto. Si llega como texto, se parsea.
 */
export const json = customType<{ data: unknown; driverData: unknown }>({
  dataType() {
    return "json";
  },
  toDriver(value) {
    return JSON.stringify(value);
  },
  fromDriver(value) {
    return typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  },
});
