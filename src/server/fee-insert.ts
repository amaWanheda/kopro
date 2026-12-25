import "server-only";

import { fees } from "@/db/schema";

import type { Db } from "./auth/types";
import { uniqueViolation } from "./errors";

/** Único de una ordinaria por lote y periodo (`ordinary_period` es null fuera de las ordinarias). */
export const ORDINARY_FEE_UNIQUE = "fees_ordinary_lot_period_unique";

/** Único de una extraordinaria por lote y definición (`extraordinary_fee_id` es null fuera de ellas). */
export const EXTRAORDINARY_FEE_UNIQUE = "fees_extraordinary_lot_unique";

const SKIPPED: readonly (string | null)[] = [ORDINARY_FEE_UNIQUE, EXTRAORDINARY_FEE_UNIQUE];

type NewFee = typeof fees.$inferInsert & { id: string };

/**
 * Inserta las cuotas (con el id ya generado) y devuelve las que quedaron. Si
 * una ordinaria del mismo lote y periodo, o una extraordinaria del mismo lote y
 * definición, ya existe (respaldo de los índices únicos,
 * p. ej. otra transacción la creó), se omite sin tocarla: el equivalente de
 * `on conflict do nothing` de PostgreSQL. Solo se omite ese duplicado: cualquier
 * otro error (llave foránea, `check`, trigger u otro único) se lanza. No se usa
 * `insert ignore`, que también convierte esos errores en advertencias.
 *
 * Primero todas de una vez; si choca, MariaDB revierte solo esa sentencia
 * (no la transacción) y se insertan una por una, omitiendo las repetidas.
 */
export async function insertFeesSkippingExisting<T extends NewFee>(tx: Db, rows: readonly T[]): Promise<T[]> {
  if (rows.length === 0) return [];
  try {
    await tx.insert(fees).values([...rows]);
    return [...rows];
  } catch (error) {
    if (!SKIPPED.includes(uniqueViolation(error))) throw error;
  }
  const inserted: T[] = [];
  for (const row of rows) {
    try {
      await tx.insert(fees).values(row);
      inserted.push(row);
    } catch (error) {
      if (!SKIPPED.includes(uniqueViolation(error))) throw error;
    }
  }
  return inserted;
}
