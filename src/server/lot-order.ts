import "server-only";

import { sql, type AnyColumn, type SQL } from "drizzle-orm";

import { lots } from "@/db/schema";

/**
 * Orden natural de una columna de manzana o lote: 2 antes que 10, y las que
 * empiezan con letra al final (sin número inicial: `nulls last`, que MariaDB no tiene).
 */
export function naturalKey(column: AnyColumn): SQL[] {
  const leadingNumber = sql`cast(nullif(regexp_substr(${column}, '^[0-9]+'), '') as unsigned)`;
  return [sql`${leadingNumber} is null`, leadingNumber, sql`${column}`];
}

/** Orden natural: 2 antes que 10, y las manzanas con letra al final. */
export const naturalOrder = [lots.blockNumber, lots.lotNumber].flatMap(naturalKey);
