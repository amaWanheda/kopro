import { z } from "zod";

import {
  PQR_BODY_MAX,
  PQR_MAX_RESPONSE_DAYS,
  PQR_MIN_RESPONSE_DAYS,
  PQR_STATUSES,
  PQR_SUBJECT_MAX,
  PQR_TYPES,
} from "@/config/pqr";

/**
 * Texto libre de una PQR: los saltos de línea del navegador (`\r\n`) se guardan
 * como `\n`, para que el límite cuente lo mismo aquí y en la base.
 */
const plainText = (empty: string, max: number) =>
  z
    .string(empty)
    .transform((v) => v.replace(/\r\n?/g, "\n").trim())
    .pipe(z.string().min(1, empty).max(max, `Máximo ${max.toLocaleString("es-CO")} caracteres.`));

export const pqrCreateSchema = z.object({
  type: z.enum(PQR_TYPES, "Elige si es una petición, una queja o un reclamo."),
  subject: plainText("Escribe el asunto.", PQR_SUBJECT_MAX).pipe(
    z.string().refine((v) => !v.includes("\n"), "El asunto va en una sola línea."),
  ),
  description: plainText("Describe tu petición, queja o reclamo.", PQR_BODY_MAX),
});

export type PqrCreateInput = z.infer<typeof pqrCreateSchema>;

export const pqrMessageSchema = z.object({ body: plainText("Escribe el mensaje.", PQR_BODY_MAX) });

export const pqrSettingsSchema = z.object({
  responseDays: z.coerce
    .number("Escribe el plazo en días.")
    .int("Escribe el plazo en días, sin decimales.")
    .min(PQR_MIN_RESPONSE_DAYS, `El plazo es de mínimo ${PQR_MIN_RESPONSE_DAYS} día.`)
    .max(PQR_MAX_RESPONSE_DAYS, `El plazo es de máximo ${PQR_MAX_RESPONSE_DAYS} días.`),
});

export const pqrIdSchema = z.uuid("PQR inválida.");

/** Filtros de la lista del panel (`?status=&type=&overdue=1&q=&page=`). Un valor inválido se ignora. */
export const pqrFiltersSchema = z.object({
  status: z.enum(PQR_STATUSES).optional().catch(undefined),
  type: z.enum(PQR_TYPES).optional().catch(undefined),
  overdue: z
    .literal("1")
    .optional()
    .catch(undefined)
    .transform((v) => v === "1"),
  q: z.string().trim().max(40).optional().catch(undefined),
  page: z.coerce.number().int().min(1).max(100_000).catch(1),
});

export type PqrFilters = z.infer<typeof pqrFiltersSchema>;

export type PqrSearch = { number: number; lotNumber: string | null } | { blockNumber: string; lotNumber: string } | { none: true };

/**
 * Búsqueda por número o lote: «PQR-12» (solo el número), «12» (número 12 o lote
 * 12), «4-12» o «4 12» (manzana 4, lote 12). Lo demás no encuentra nada.
 */
export function parsePqrSearch(q: string): PqrSearch {
  const text = q.trim().toUpperCase();
  const labelled = /^PQR\s*-?\s*(\d{1,9})$/.exec(text);
  if (labelled) return { number: Number(labelled[1]), lotNumber: null };
  if (/^\d{1,5}$/.test(text)) return { number: Number(text), lotNumber: text };
  const lot = /^([0-9A-Z]{1,5})\s*[-·\s]\s*([0-9A-Z]{1,5})$/.exec(text);
  if (lot) return { blockNumber: lot[1] ?? "", lotNumber: lot[2] ?? "" };
  return { none: true };
}
