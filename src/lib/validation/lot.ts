import { z } from "zod";

import { LOT_LOCATIONS, LOT_STATUSES } from "@/config/lots";

import { lotPart } from "./login";
import { newResidentSchema, relationSchema } from "./resident";

/**
 * Área en m² como texto, con coma o punto decimal y sin separador de miles:
 * `1.234` se rechaza porque puede ser 1234 o 1,234. Devuelve `"1234.5"`.
 */
export const areaSchema = z
  .string("Falta el área.")
  .trim()
  .min(1, { message: "Falta el área.", abort: true })
  .refine((v) => !v.startsWith("-"), { message: "El área debe ser mayor que cero.", abort: true })
  .regex(/^\d{1,8}([.,]\d{1,2})?$/, {
    message: "Escribe el área en números, sin puntos de miles y con máximo 2 decimales.",
    abort: true,
  })
  .refine((v) => /[1-9]/.test(v), "El área debe ser mayor que cero.")
  .transform((v) => v.replace(",", ".").replace(/^0+(?=\d)/, ""));

export const lotSchema = z.object({
  blockNumber: lotPart("Escribe la manzana: hasta 5 letras o números."),
  lotNumber: lotPart("Escribe el lote: hasta 5 letras o números."),
  areaM2: areaSchema,
  location: z.enum(LOT_LOCATIONS, "La ubicación debe ser esquinero o medianero."),
  status: z.enum(LOT_STATUSES, "El estado debe ser «Con propietario» o «Sin propietario»."),
});

export type LotInput = z.infer<typeof lotSchema>;

/**
 * Residente que el formulario de Lotes asigna al lote vendido: ninguno, uno
 * existente del proyecto (el servidor comprueba que lo sea) o uno nuevo, con
 * los mismos campos y validaciones del formulario de Residentes.
 */
export const lotResidentSchema = z.preprocess(
  (v) => {
    // Sin la sección (o sin elegir): ninguno. El servidor decide si hacía falta.
    const data: Record<string, unknown> = typeof v === "object" && v !== null ? { ...v } : {};
    return data.residentMode ? data : { ...data, residentMode: "none" };
  },
  z.discriminatedUnion(
    "residentMode",
    [
      z.object({ residentMode: z.literal("none") }),
      z.object({
        residentMode: z.literal("existing"),
        residentId: z.uuid("Elige el residente de la lista."),
        relation: relationSchema,
      }),
      newResidentSchema.extend({ residentMode: z.literal("new"), relation: relationSchema }),
    ],
    "Elige si el residente ya existe o es nuevo.",
  ),
);

export type LotResidentChoice = z.infer<typeof lotResidentSchema>;

/** Residente que el formulario vio en el lote (vacío: ninguno). Si cambió al guardar, no se reemplaza. */
export const expectedResidentSchema = z.object({
  currentResidentId: z.preprocess((v) => (v === "" || v === undefined ? null : v), z.uuid().nullable()),
});

/** Filtros de la URL: un valor inválido se ignora en vez de romper la página. */
export const lotFiltersSchema = z.object({
  q: z.string().trim().toUpperCase().max(20).catch(""),
  block: z
    .string()
    .regex(/^[1-9A-Z][0-9A-Z]{0,4}$/)
    .optional()
    .catch(undefined),
  location: z.enum(LOT_LOCATIONS).optional().catch(undefined),
  status: z.enum(LOT_STATUSES).optional().catch(undefined),
  page: z.coerce.number().int().min(1).max(100_000).catch(1),
  /** Columna ordenable: `resident` (A-Z) o `-resident` (Z-A). Sin ella, orden natural. */
  sort: z.enum(["resident", "-resident"]).optional().catch(undefined),
});

export type LotFilters = z.infer<typeof lotFiltersSchema>;
