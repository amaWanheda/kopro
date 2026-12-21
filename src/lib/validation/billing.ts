import Decimal from "decimal.js";
import { z } from "zod";

import { MAX_COP_FOR_CENTS } from "@/lib/money";

/**
 * Porcentaje efectivo anual como texto exacto (nunca float): `25`, `17,84` o
 * `17.84`, con hasta 4 decimales. Devuelve `"17.84"`.
 */
function percentSchema(label: string, { allowZero }: { allowZero: boolean }) {
  return z
    .string(`Escribe ${label}.`)
    .trim()
    .min(1, { message: `Escribe ${label}.`, abort: true })
    .regex(/^\d{1,3}([.,]\d{1,4})?$/, {
      message: `Escribe ${label} como porcentaje, con máximo 4 decimales (p. ej. 25 o 17,84).`,
      abort: true,
    })
    // Forma única: `017,8400` → `17.84`, `25.0` → `25`.
    .transform((v) =>
      v
        .replace(",", ".")
        .replace(/^0+(?=\d)/, "")
        .replace(/(\.\d*?)0+$/, "$1")
        .replace(/\.$/, ""),
    )
    .refine((v) => Number(v.split(".")[0]) < 100 || /^100(\.0+)?$/.test(v), `${label} no puede pasar de 100 %.`)
    .refine((v) => allowZero || /[1-9]/.test(v), `${label} debe ser mayor que cero.`);
}

const day = (label: string) =>
  z.coerce
    .number(`Escribe ${label}.`)
    .int(`${label} debe ser un número entero.`)
    .min(1, `${label} va del 1 al 28.`)
    .max(28, `${label} va del 1 al 28.`);

/** Pesos con o sin puntos de miles (`50.000` o `50000`); vacío = sin abonos parciales. */
const optionalPesos = z
  .string()
  .trim()
  .transform((v, ctx) => {
    if (v === "") return null;
    if (!/^(\d{1,3}(\.\d{3})+|\d+)$/.test(v)) {
      ctx.addIssue({ code: "custom", message: "Escribe el valor en pesos, sin decimales (p. ej. 50.000)." });
      return z.NEVER;
    }
    const amount = Number(v.replaceAll(".", ""));
    if (amount <= 0 || amount > MAX_COP_FOR_CENTS) {
      ctx.addIssue({ code: "custom", message: "El abono mínimo debe ser mayor que cero." });
      return z.NEVER;
    }
    return amount;
  });

const minutes = (label: string, min: number, max: number) =>
  z.coerce
    .number(`Escribe ${label}.`)
    .int(`${label} debe ser un número entero de minutos.`)
    .min(min, `${label} va de ${min} a ${max} minutos.`)
    .max(max, `${label} va de ${min} a ${max} minutos.`);

/** Porcentaje exacto para mostrar en es-CO: `"29.265"` → `"29,265 %"`. */
export function formatPct(value: string): string {
  return `${value.replace(".", ",")} %`;
}

/** Tope legal de la mora de un mes: 1,5 × IBC, en decimal exacto (`"19.51"` → `"29.265"`). */
export function legalCapPct(ibcPct: string): string {
  return new Decimal(ibcPct).times("1.5").toFixed();
}

/** ¿La tasa supera el tope? Igual al tope se acepta. Ambos como texto exacto. */
export function exceedsCap(ratePct: string, capPct: string): boolean {
  return new Decimal(ratePct).greaterThan(capPct);
}

/** Mensaje cuando la tasa supera el tope; `month` (`"enero de 2027"`) si no es el mes vigente. */
export function capExceededMessage(capPct: string, ibcPct: string, month = "este mes"): string {
  return `La tasa supera el tope legal de ${month}: ${formatPct(capPct)} (1,5 × IBC de ${formatPct(ibcPct)}).`;
}

/** Parámetros de cobro del proyecto, desde el formulario del panel. */
export const billingSettingsSchema = z
  .object({
    lateInterestRatePct: percentSchema("la tasa de mora", { allowZero: true }),
    feeDueDay: day("El día de vencimiento"),
    feeGraceDay: day("El último día sin mora"),
    minPartialPayment: optionalPesos,
    checkoutTtlMinutes: minutes("La vigencia del pago en Wompi", 5, 1440),
    checkoutReuseMarginMinutes: minutes("El margen para reutilizar un pago", 0, 1439),
  })
  .refine((v) => v.feeGraceDay >= v.feeDueDay, {
    message: "El último día sin mora no puede ser antes del vencimiento.",
    path: ["feeGraceDay"],
  })
  .refine((v) => v.checkoutReuseMarginMinutes < v.checkoutTtlMinutes, {
    message: "El margen para reutilizar debe ser menor que la vigencia del pago.",
    path: ["checkoutReuseMarginMinutes"],
  });

export type BillingSettingsInput = z.infer<typeof billingSettingsSchema>;

/** IBC certificado de un mes (`<input type="month">`: `2026-12`). */
export const ibcRateSchema = z.object({
  month: z
    .string("Elige el mes.")
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Elige el mes.")
    .transform((v) => `${v}-01`),
  ratePct: percentSchema("el IBC", { allowZero: false }),
});

export type IbcRateInput = z.infer<typeof ibcRateSchema>;

const isoDay = z
  .string("Elige la fecha de vigencia.")
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Elige la fecha de vigencia.")
  .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), {
    message: "La fecha de vigencia no es válida.",
  });

const correctionReason = z
  .string("Escribe el motivo de la corrección.")
  .trim()
  .min(5, "Escribe el motivo de la corrección (mínimo 5 caracteres).")
  .max(300, "El motivo puede tener máximo 300 caracteres.");

/** Corrección hacia adelante del IBC de un mes que ya se usó en pagos aplicados. */
export const ibcCorrectionSchema = z.object({
  month: z
    .string("Elige el mes.")
    .regex(/^\d{4}-(0[1-9]|1[0-2])-01$/, "Elige el mes."),
  ratePct: percentSchema("el IBC corregido", { allowZero: false }),
  effectiveFrom: isoDay,
  reason: correctionReason,
});

export type IbcCorrectionInput = z.infer<typeof ibcCorrectionSchema>;

/** Corrección hacia adelante de la tasa de mora del proyecto, cuando ya se usó. */
export const lateRateCorrectionSchema = z.object({
  ratePct: percentSchema("la tasa de mora corregida", { allowZero: true }),
  effectiveFrom: isoDay,
  reason: correctionReason,
});

export type LateRateCorrectionInput = z.infer<typeof lateRateCorrectionSchema>;

/** Corrección hacia adelante de los días de vencimiento y de gracia, cuando ya se usaron. */
export const feeDaysCorrectionSchema = z
  .object({
    dueDay: day("El día de vencimiento"),
    graceDay: day("El último día sin mora"),
    /** `<input type="month">`: rige para las cuotas desde ese periodo. */
    effectiveFrom: z
      .string("Elige el mes desde el que rige.")
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Elige el mes desde el que rige.")
      .transform((v) => `${v}-01`),
    reason: correctionReason,
  })
  .refine((v) => v.graceDay >= v.dueDay, {
    message: "El último día sin mora no puede ser antes del vencimiento.",
    path: ["graceDay"],
  });

export type FeeDaysCorrectionInput = z.infer<typeof feeDaysCorrectionSchema>;
