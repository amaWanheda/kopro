import Decimal from "decimal.js";
import { z } from "zod";

import { MAX_COP_FOR_CENTS } from "@/lib/money";

/**
 * Cuota del mes en curso de un lote que se asigna cuando el resto de lotes ya
 * la tiene generada: la administración elige completa, proporcional a los días
 * que quedan (incluido el del alta), ninguna o un monto manual.
 */
export const CURRENT_FEE_OPTIONS = ["full", "proportional", "none", "manual"] as const;

export type CurrentFeeOption = (typeof CURRENT_FEE_OPTIONS)[number];

export type CurrentFeeChoice =
  | { option: "full" }
  | { option: "proportional" }
  | { option: "none" }
  | { option: "manual"; amount: number };

export const CURRENT_FEE_OPTION_LABELS: Record<CurrentFeeOption, string> = {
  full: "Cuota completa",
  proportional: "Proporcional a los días que quedan",
  none: "Sin cuota de este mes",
  manual: "Otro monto",
};

const Dec = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

function parts(day: string): { year: number; month: number; date: number } {
  const match = DAY.exec(day);
  if (!match) throw new RangeError(`Fecha inválida: ${day}`);
  return { year: Number(match[1]), month: Number(match[2]), date: Number(match[3]) };
}

/** Días del mes de `day` (`2028-02-10` → 29). */
export function daysInMonth(day: string): number {
  const { year, month } = parts(day);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Primer día del mes de `day`: el periodo (`2026-12-18` → `2026-12-01`). */
export const periodOf = (day: string) => `${day.slice(0, 7)}-01`;

/**
 * Cuota proporcional: monto × días que quedan (incluido el del alta) / días
 * del mes, con precisión decimal y redondeada una sola vez al peso más cercano.
 */
export function proratedFee(amount: number, assignedOn: string): number {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new RangeError(`Monto inválido: ${amount}`);
  const total = daysInMonth(assignedOn);
  const remaining = total - parts(assignedOn).date + 1;
  return new Dec(amount).times(remaining).dividedBy(total).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
}

/** Monto de la cuota del mes en curso según la opción; `null` = sin cuota. */
export function currentFeeAmount(choice: CurrentFeeChoice, fullAmount: number, assignedOn: string): number | null {
  switch (choice.option) {
    case "full":
      return fullAmount;
    case "proportional": {
      const amount = proratedFee(fullAmount, assignedOn);
      return amount > 0 ? amount : null;
    }
    case "none":
      return null;
    case "manual":
      if (choice.amount > fullAmount) throw new RangeError("El monto manual supera la cuota completa.");
      return choice.amount;
  }
}

const OPTION_MESSAGE = "Elige qué hacer con la cuota de este mes.";

/** Monto manual en pesos: entero positivo, con o sin puntos de miles. */
export const manualAmountSchema = z
  .string("Escribe el monto de la cuota de este mes.")
  .trim()
  .regex(/^(\d{1,3}(\.\d{3})+|\d+)$/, "Escribe el monto en pesos, sin decimales (p. ej. 120.000).")
  .transform((v) => Number(v.replaceAll(".", "")))
  .refine((v) => v > 0, "El monto debe ser mayor que cero.")
  .refine((v) => v <= MAX_COP_FOR_CENTS, "El monto es demasiado alto.");

/**
 * Campos del formulario (`currentFeeOption`, `currentFeeAmount`) → elección.
 * Ambos vacíos = no se eligió (el servidor lo exige solo si hace falta). El
 * tope (≤ la cuota completa) lo comprueba el servidor, que conoce la cuota.
 */
export const currentFeeChoiceSchema = z
  .object({
    currentFeeOption: z.preprocess(
      (v) => (v === "" || v === null ? undefined : v),
      z.enum(CURRENT_FEE_OPTIONS, OPTION_MESSAGE).optional(),
    ),
    currentFeeAmount: z.preprocess((v) => (v === null ? undefined : v), z.string().optional()),
  })
  .transform((v, ctx): CurrentFeeChoice | undefined => {
    if (v.currentFeeOption === undefined) return undefined;
    if (v.currentFeeOption !== "manual") return { option: v.currentFeeOption };
    const amount = manualAmountSchema.safeParse(v.currentFeeAmount ?? "");
    if (!amount.success) {
      for (const issue of amount.error.issues) {
        ctx.addIssue({ code: "custom", path: ["currentFeeAmount"], message: issue.message });
      }
      return z.NEVER;
    }
    return { option: "manual", amount: amount.data };
  });

/**
 * Elección de cada cuota extraordinaria del mes en curso, por el id de su
 * definición. La misma regla que la ordinaria: completa, proporcional, ninguna
 * o un monto manual (≤ la cuota, lo comprueba el servidor).
 */
export type ExtraFeeChoices = Readonly<Record<string, CurrentFeeChoice>>;

/** Campos del formulario: `extraFeeOption.<id>` y `extraFeeAmount.<id>`, uno por extraordinaria. */
export const EXTRA_FEE_OPTION_FIELD = "extraFeeOption.";
export const EXTRA_FEE_AMOUNT_FIELD = "extraFeeAmount.";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Lee del formulario la elección de cada extraordinaria del mes. Los campos de
 * otros nombres se ignoran; sin elección para una, no aparece (el servidor la
 * exige si hace falta).
 */
export const extraFeeChoicesSchema = z.record(z.string(), z.unknown()).transform((form, ctx): ExtraFeeChoices => {
  const choices: Record<string, CurrentFeeChoice> = {};
  for (const [key, value] of Object.entries(form)) {
    if (!key.startsWith(EXTRA_FEE_OPTION_FIELD)) continue;
    const id = key.slice(EXTRA_FEE_OPTION_FIELD.length);
    if (!UUID.test(id)) continue;
    const parsed = currentFeeChoiceSchema.safeParse({
      currentFeeOption: value,
      currentFeeAmount: form[`${EXTRA_FEE_AMOUNT_FIELD}${id}`],
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const field = issue.path[0] === "currentFeeAmount" ? EXTRA_FEE_AMOUNT_FIELD : EXTRA_FEE_OPTION_FIELD;
        ctx.addIssue({ code: "custom", path: [`${field}${id}`], message: issue.message });
      }
      continue;
    }
    if (parsed.data) choices[id.toLowerCase()] = parsed.data;
  }
  return choices;
});

/**
 * Celda de la importación («cuota_mes_actual» o «cuota_extraordinaria_mes_actual»):
 * `completa`, `proporcional`, `ninguna` o un monto. Vacía → `undefined`: sin
 * decidir (la administración elige en la pantalla antes de importar).
 */
export function parseCurrentFeeCell(
  value: string,
  column = "cuota_mes_actual",
): CurrentFeeChoice | undefined | { error: string } {
  const text = value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  if (text === "") return undefined;
  if (text === "completa") return { option: "full" };
  if (text === "proporcional") return { option: "proportional" };
  if (text === "ninguna") return { option: "none" };
  const amount = manualAmountSchema.safeParse(text.replace(/^\$\s*/, ""));
  if (amount.success) return { option: "manual", amount: amount.data };
  return { error: `En «${column}» escribe completa, proporcional, ninguna o un monto en pesos.` };
}

/**
 * Cuotas del mes en curso ya creadas para los demás lotes, y el día de hoy en
 * Colombia, para el formulario que vende un lote: la ordinaria (`ordinary`, su
 * valor, o null) y cada extraordinaria, con su valor y su nota.
 */
export type CurrentMonthFeeInfo = {
  period: string;
  today: string;
  ordinary: number | null;
  extraordinary: { id: string; amount: number; note: string }[];
};

/** Lo que el servidor sabe del mes en curso → lo que necesita el formulario (null si no hay nada que elegir). */
export function currentMonthFeeInfo(
  current: {
    period: string;
    ordinary: { amount: number } | null;
    extraordinary: readonly { id: string; amount: number; note: string }[];
  },
  today: string,
): CurrentMonthFeeInfo | null {
  if (!current.ordinary && current.extraordinary.length === 0) return null;
  return {
    period: current.period,
    today,
    ordinary: current.ordinary?.amount ?? null,
    extraordinary: current.extraordinary.map(({ id, amount, note }) => ({ id, amount, note })),
  };
}
