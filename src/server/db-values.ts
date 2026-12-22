import "server-only";

import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

/**
 * Entero exacto desde un valor de MariaDB. `SUM` de un `bigint` es `DECIMAL`
 * y mysql2 lo entrega como texto (`"1234"`); `COUNT` y los `bigint`, como
 * número. Se convierte sin pasar por float: el texto se valida como entero y
 * se pasa por `BigInt`; si no cabe en un entero seguro de JavaScript, falla en
 * vez de redondear.
 */
export function toSafeInteger(value: unknown): number {
  let exact: bigint;
  if (typeof value === "bigint") {
    exact = value;
  } else if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new RangeError(`No es un entero seguro: ${value}`);
    return value;
  } else if (typeof value === "string" && /^-?\d+(\.0+)?$/.test(value.trim())) {
    exact = BigInt(value.trim().replace(/\.0+$/, ""));
  } else {
    throw new TypeError(`No es un entero: ${String(value)}`);
  }
  if (exact > BigInt(Number.MAX_SAFE_INTEGER) || exact < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new RangeError(`El entero ${exact} no cabe en un número seguro.`);
  }
  return Number(exact);
}

/** `coalesce(sum(x), 0)` como entero exacto (pesos, días, conteos). */
export function sumInt(value: SQLWrapper | SQL): SQL<number> {
  return sql`coalesce(sum(${value}), 0)`.mapWith(toSafeInteger);
}

/** Un valor entero calculado en SQL (p. ej. `a + coalesce(...)`) como entero exacto. */
export function asInt(value: SQL): SQL<number> {
  return sql`${value}`.mapWith(toSafeInteger);
}
