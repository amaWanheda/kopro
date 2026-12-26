import { z } from "zod";

import {
  CIRCULAR_AUDIENCES,
  CIRCULAR_BODY_MAX,
  CIRCULAR_MAX_BLOCKS,
  CIRCULAR_REASON_MAX,
  CIRCULAR_STATUSES,
  CIRCULAR_TITLE_MAX,
} from "@/config/circulars";

/**
 * Texto libre de una circular: los saltos de línea del navegador (`\r\n`) se
 * guardan como `\n`, para que el límite cuente lo mismo aquí y en la base.
 */
const plainText = (empty: string, max: number) =>
  z
    .string(empty)
    .transform((v) => v.replace(/\r\n?/g, "\n").trim())
    .pipe(z.string().min(1, empty).max(max, `Máximo ${max.toLocaleString("es-CO")} caracteres.`));

/** Manzana con el formato de `lots.block_number` («4», «B»): en mayúsculas y sin ceros a la izquierda. */
const blockNumber = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[1-9A-Z][0-9A-Z]{0,4}$/, "Manzana inválida.");

/**
 * Borrador de una circular. `blocks` solo cuenta con `audience = 'blocks'` (con
 * al menos una); con todo el proyecto se ignora. Que las manzanas existan en el
 * proyecto lo comprueba el servidor.
 */
export const circularDraftSchema = z
  .object({
    title: plainText("Escribe el título.", CIRCULAR_TITLE_MAX).pipe(
      z.string().refine((v) => !v.includes("\n"), "El título va en una sola línea."),
    ),
    body: plainText("Escribe el texto de la circular.", CIRCULAR_BODY_MAX),
    audience: z.enum(CIRCULAR_AUDIENCES, "Elige a quién va dirigida."),
    blocks: z.array(blockNumber).max(CIRCULAR_MAX_BLOCKS, "Demasiadas manzanas."),
    important: z.boolean(),
  })
  .transform((v) => ({ ...v, blocks: v.audience === "project" ? [] : [...new Set(v.blocks)].sort() }))
  .refine((v) => v.audience === "project" || v.blocks.length > 0, { message: "Elige al menos una manzana.", path: ["blocks"] });

export type CircularDraftInput = z.infer<typeof circularDraftSchema>;

/** Lee el borrador de un `FormData` del panel (`blocks` repetido, `important` = «on»). */
export function circularDraftFromForm(data: FormData): CircularDraftInput {
  return circularDraftSchema.parse({
    title: data.get("title"),
    body: data.get("body"),
    audience: data.get("audience"),
    blocks: data.getAll("blocks").filter((b): b is string => typeof b === "string"),
    important: data.get("important") === "on",
  });
}

export const circularWithdrawSchema = z.object({
  reason: plainText("Escribe el motivo del retiro.", CIRCULAR_REASON_MAX),
});

export const circularIdSchema = z.uuid("Circular inválida.");

/** Filtros de la lista del panel (`?status=&page=`). Un valor inválido se ignora. */
export const circularFiltersSchema = z.object({
  status: z.enum(CIRCULAR_STATUSES).optional().catch(undefined),
  page: z.coerce.number().int().min(1).max(100_000).catch(1),
});

export type CircularFilters = z.infer<typeof circularFiltersSchema>;
