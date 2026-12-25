import { z } from "zod";

import {
  EXTRAORDINARY_NOTE_MAX,
  EXTRAORDINARY_NOTE_MIN,
  FEE_KINDS,
  GENERATED_FEE_KINDS,
  MAX_GENERATION_MONTHS,
  type GeneratedFeeKind,
} from "@/config/fees";
import { MAX_COP_FOR_CENTS } from "@/lib/money";

import { lotPart } from "./login";

/** Mes `2026-12` (campo `<input type="month">`), entre 2000 y 2099. */
const MONTH = /^(20\d{2})-(0[1-9]|1[0-2])$/;

/** Valor en pesos, entero positivo, con o sin puntos de miles (`348.000` o `348000`). */
const pesos = (what: string) =>
  z
  .string(`Escribe el valor de ${what}.`)
  .trim()
  .min(1, { message: `Escribe el valor de ${what}.`, abort: true })
  .transform((v, ctx) => {
    if (!/^(\d{1,3}(\.\d{3})+|\d+)$/.test(v)) {
      ctx.addIssue({ code: "custom", message: "Escribe el valor en pesos, sin decimales (p. ej. 348.000)." });
      return z.NEVER;
    }
    const amount = Number(v.replaceAll(".", ""));
    if (amount <= 0) {
      ctx.addIssue({ code: "custom", message: "El valor debe ser mayor que cero." });
      return z.NEVER;
    }
    if (amount > MAX_COP_FOR_CENTS) {
      ctx.addIssue({ code: "custom", message: "El valor es demasiado alto." });
      return z.NEVER;
    }
    return amount;
  });

/** Mes `YYYY-MM` del formulario, guardado como su primer día (`YYYY-MM-01`). */
const month = (message: string) =>
  z
    .string(message)
    .trim()
    .regex(MONTH, message)
    .transform((v) => `${v}-01`);

/**
 * Meses elegidos (`YYYY-MM`), sin repetir, como su primer día y en orden. No
 * tienen que ser seguidos: se marcan los que aún no tienen cuota.
 */
const periodsSchema = z
  .array(month("Elige un mes válido."), "Elige al menos un mes.")
  .min(1, "Elige al menos un mes.")
  .max(MAX_GENERATION_MONTHS, `Elige como máximo ${MAX_GENERATION_MONTHS} meses.`)
  .refine((periods) => new Set(periods).size === periods.length, "Hay un mes repetido.")
  .transform((periods) => [...periods].sort());

/**
 * Acta de asamblea, opcional (la asamblea aún no existe): vacía o ausente → null.
 * Si se escribe, de 3 a 120 caracteres.
 */
const assemblyReferenceSchema = z.preprocess(
  (v) => (v === undefined || v === null || (typeof v === "string" && v.trim() === "") ? null : v),
  z
    .string("Escribe la referencia del acta de asamblea.")
    .trim()
    .min(3, "Escribe la referencia del acta de asamblea (p. ej. Acta 12 de 2026) o déjala vacía.")
    .max(120, "La referencia del acta no puede pasar de 120 caracteres.")
    .nullable(),
);

/**
 * Nota de una cuota extraordinaria: obligatoria, de 10 a 500 caracteres (sin los
 * espacios al inicio y al final), en texto plano. La ven la administración y el
 * residente. La base exige lo mismo (`extraordinary_fees_note_length`).
 */
export const extraordinaryNoteSchema = z
  .string("Escribe la nota de la cuota extraordinaria.")
  .trim()
  .min(1, { message: "Escribe la nota de la cuota extraordinaria.", abort: true })
  .min(EXTRAORDINARY_NOTE_MIN, `La nota debe tener al menos ${EXTRAORDINARY_NOTE_MIN} caracteres.`)
  .max(EXTRAORDINARY_NOTE_MAX, `La nota no puede pasar de ${EXTRAORDINARY_NOTE_MAX} caracteres.`);

const feeGenerationFields = {
  periods: periodsSchema,
  kind: z.enum(GENERATED_FEE_KINDS, "Elige el tipo de cuota."),
  amount: pesos("la cuota"),
  assemblyReference: assemblyReferenceSchema,
  /** Solo en la extraordinaria (obligatoria); en la ordinaria se ignora. */
  note: z.unknown().optional(),
};

/** La nota se valida solo en la extraordinaria; la ordinaria queda con `note: null`. */
function withNote<T extends { kind: GeneratedFeeKind; note?: unknown }>(
  value: T,
  ctx: z.RefinementCtx,
): Omit<T, "note"> & { note: string | null } {
  if (value.kind !== "extraordinary") return { ...value, note: null };
  const note = extraordinaryNoteSchema.safeParse(value.note ?? "");
  if (!note.success) {
    for (const issue of note.error.issues) ctx.addIssue({ code: "custom", path: ["note"], message: issue.message });
    return z.NEVER;
  }
  return { ...value, note: note.data };
}

/**
 * Generación de cuotas desde el panel: el mismo valor para todos los lotes con
 * residente, en cada mes elegido. Cada periodo se guarda como el primer día del
 * mes. El valor es siempre el que escribe la administración: nunca hay un valor
 * por defecto. La extraordinaria exige su nota; si se crean varios meses a la
 * vez, todos comparten la misma.
 */
export const feeGenerationSchema = z.object(feeGenerationFields).transform(withNote);

export type FeeGenerationInput = z.infer<typeof feeGenerationSchema>;

/**
 * Multa a un solo lote. Exige el motivo y la referencia (acta o decisión del
 * consejo). Puede haber varias por lote y periodo. No genera mora.
 */
/**
 * Multa a un solo lote. El periodo llega como mes (`01`–`12`) y año en dos
 * desplegables (el campo `type="month"` no se ve en Safari) y sale como `2026-12-01`.
 */
export const fineSchema = z
  .object({
  month: z.string("Elige el mes.").regex(/^(0[1-9]|1[0-2])$/, "Elige el mes."),
  year: z.string("Elige el año.").regex(/^20\d{2}$/, "Elige el año."),
  blockNumber: lotPart("Escribe la manzana."),
  lotNumber: lotPart("Escribe el lote."),
  amount: pesos("la multa"),
  reason: z
    .string("Escribe el motivo de la multa.")
    .trim()
    .min(1, "Escribe el motivo de la multa.")
    .max(300, "El motivo no puede pasar de 300 caracteres."),
  reference: z
    .string("Escribe el acta o la decisión del consejo.")
    .trim()
    .min(3, "Escribe el acta o la decisión del consejo (p. ej. Acta del consejo 5 de 2026).")
    .max(120, "La referencia no puede pasar de 120 caracteres."),
  })
  .transform(({ month, year, ...fine }) => ({ ...fine, period: `${year}-${month}-01` }));

export type FineInput = z.infer<typeof fineSchema>;

/** Confirmación: los mismos datos y las cuotas nuevas que mostró la vista previa. */
export const feeGenerationConfirmSchema = z
  .object({
    ...feeGenerationFields,
    expectedNewFees: z.coerce.number().int().min(0).max(10_000_000),
  })
  .transform(withNote);

export type FeeGenerationConfirmInput = z.infer<typeof feeGenerationConfirmSchema>;

/** Mes de un filtro de la URL (`2026-12`) → `2026-12-01`; inválido, se ignora. */
const filterMonth = z
  .string()
  .regex(MONTH)
  .transform((v) => `${v}-01`)
  .optional()
  .catch(undefined);

/**
 * Filtros de la tabla de cuotas: un rango de meses (`from`, `to`, ambos
 * incluidos; cualquiera puede faltar) y el tipo. `period` es un mes concreto
 * (enlaces antiguos): equivale a `from` = `to`. Un rango al revés se ordena.
 */
export const feeFiltersSchema = z
  .object({
    period: filterMonth,
    from: filterMonth,
    to: filterMonth,
    kind: z.enum(FEE_KINDS).optional().catch(undefined),
    page: z.coerce.number().int().min(1).max(100_000).catch(1),
  })
  .transform(({ period, from = period, to = period, kind, page }) => {
    const [first, last] = from && to && from > to ? [to, from] : [from, to];
    return {
      ...(first ? { from: first } : {}),
      ...(last ? { to: last } : {}),
      ...(kind ? { kind } : {}),
      page,
    };
  });

export type FeeFilters = z.infer<typeof feeFiltersSchema>;

/**
 * Un grupo de la tabla, para desplegar sus lotes: la ordinaria por mes, la
 * extraordinaria por su definición (`definitionId`) y la multa por mes y valor.
 */
export const feeGroupSchema = z
  .object({
    period: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])-01$/),
    kind: z.enum(FEE_KINDS),
    amount: z.number().int().positive().max(MAX_COP_FOR_CENTS),
    definitionId: z.uuid().nullable().default(null),
  })
  .refine((g) => (g.kind === "extraordinary") === (g.definitionId !== null), { path: ["definitionId"] });

/** Lo que identifica un grupo; `definitionId` solo en la extraordinaria. */
export type FeeGroupKey = z.input<typeof feeGroupSchema>;

/** Nuevo monto de la cuota ordinaria de un mes (`2026-12-01`). */
export const feeMonthEditSchema = z.object({
  period: z.string("Elige el mes.").regex(/^20\d{2}-(0[1-9]|1[0-2])-01$/, "Elige el mes."),
  amount: pesos("la cuota"),
});

export type FeeMonthEditInput = z.infer<typeof feeMonthEditSchema>;

/** Confirmación: los mismos datos y los lotes que mostró la vista previa. */
export const feeMonthEditConfirmSchema = feeMonthEditSchema.extend({
  expectedLots: z.coerce.number().int().min(0).max(1_000_000),
});

export type FeeMonthEditConfirmInput = z.infer<typeof feeMonthEditConfirmSchema>;

/**
 * Corrección de una extraordinaria (`id` de su definición): el valor y la nota
 * vigentes. El formulario los manda los dos; si solo cambia la nota, no hay ajustes.
 */
export const extraordinaryFeeEditSchema = z.object({
  id: z.uuid("Elige la cuota extraordinaria."),
  amount: pesos("la cuota"),
  note: extraordinaryNoteSchema,
});

export type ExtraordinaryFeeEditInput = z.infer<typeof extraordinaryFeeEditSchema>;

/** Confirmación: los mismos datos y los lotes que mostró la vista previa. */
export const extraordinaryFeeEditConfirmSchema = extraordinaryFeeEditSchema.extend({
  expectedLots: z.coerce.number().int().min(0).max(1_000_000),
});

export type ExtraordinaryFeeEditConfirmInput = z.infer<typeof extraordinaryFeeEditConfirmSchema>;
