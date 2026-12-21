import Decimal from "decimal.js";

import type { FeeKind } from "@/config/fees";

/**
 * Interés de mora de las cuotas de administración (CLAUDE.md, sección "Mora").
 * Función pura: no lee la base ni el reloj. Fechas como días de Bogotá
 * (`2026-12-18`); la hora no importa.
 *
 * - Solo la cuota ORDINARIA genera mora. Extraordinarias y multas, no.
 * - Vence el día `dueDay` del mes del periodo; sin mora hasta el día `graceDay`.
 *   Si se paga después, la mora corre desde el día siguiente al vencimiento
 *   hasta el día del pago, ambos incluidos.
 * - Por tramos mensuales: en cada mes, tasa = min(tasa del proyecto, 1,5 × IBC
 *   del mes), en efectivo anual. Tasa diaria = (1 + tasa)^(1/365) − 1.
 * - Interés simple, nunca compuesto: el tramo de n días rinde
 *   capital × diaria × n.
 * - Solo sobre capital: la base es siempre el capital vencido pendiente, nunca
 *   la mora causada antes (sin anatocismo).
 * - Decimal exacto (decimal.js, 60 dígitos) y un solo redondeo al peso, por
 *   cuota, al final.
 */

/** Precisión propia: no toca la configuración global de decimal.js. */
const Dec = Decimal.clone({ precision: 60, rounding: Decimal.ROUND_HALF_UP });
type Dec = Decimal;

export type { FeeKind };

export type LateInterestTerms = {
  /**
   * Tasa de mora del proyecto en % efectivo anual, como texto exacto (`"25"`,
   * `"25.0000"`). Null si no está registrada: solo falla si hay mora que liquidar.
   */
  annualRatePct: string | null;
  /** Día del mes en que vence la cuota (1..28). */
  dueDay: number;
  /** Último día del mes sin mora (dueDay..28). */
  graceDay: number;
  /** IBC certificado en % efectivo anual, por mes (`"2026-12"` → `"17.84"`). */
  ibcByMonth: ReadonlyMap<string, string>;
  /**
   * Correcciones del IBC por mes: cada una rige desde `from` (incluido) hasta
   * el fin del mes o la siguiente corrección. Nunca cambian días anteriores.
   */
  ibcCorrections?: ReadonlyMap<string, readonly RateCorrection[]>;
  /** Correcciones de la tasa del proyecto, cada una desde `from` (incluido). */
  rateCorrections?: readonly RateCorrection[];
  /**
   * Correcciones de los días de vencimiento y de gracia: cada una rige para las
   * cuotas cuyo periodo es `from` (primer día de un mes) o posterior.
   */
  feeDayCorrections?: readonly FeeDayCorrection[];
  /**
   * Si se da, anota los parámetros que intervinieron en la mora calculada: el
   * mes de cada IBC y si se usó la tasa del proyecto. Así un pago aplicado
   * bloquea los valores que usó (`rate_usages`).
   */
  usage?: RateUsage;
};

/** Un valor corregido que rige desde `from` (día de Bogotá, incluido). */
export type RateCorrection = { from: string; ratePct: string };

/** Días de vencimiento y de gracia corregidos, para los periodos desde `from`. */
export type FeeDayCorrection = { from: string; dueDay: number; graceDay: number };

/** Parámetros que usó un cálculo de mora (o de vencimientos). */
export type RateUsage = { ibcMonths: Set<string>; lateRate: boolean; feeDays: boolean };

export const newRateUsage = (): RateUsage => ({ ibcMonths: new Set(), lateRate: false, feeDays: false });

/** Abono a capital de la cuota en una fecha (pagos ya registrados). */
export type CapitalPayment = { date: string; amount: number };

export type InterestFee = {
  /** Primer día del mes del periodo: `2026-12-01`. */
  period: string;
  kind: FeeKind;
  /** Capital de la cuota (valor más ajustes), en pesos. */
  capital: number;
  /** Abonos a capital, en cualquier orden. */
  capitalPayments: readonly CapitalPayment[];
  /**
   * Día en que se asignó el lote, si la cuota del mes se le creó al asignarlo:
   * la gracia no termina antes de ese día y la mora corre desde el siguiente.
   */
  assignedOn?: string | null;
};

/** Falta el IBC de un mes: nunca se supone. */
export class MissingIbcError extends Error {
  constructor(public readonly month: string) {
    super(`Falta registrar el IBC certificado de ${month}.`);
    this.name = "MissingIbcError";
  }
}

/** Parámetros de mora ausentes o fuera de rango. */
export class LateInterestConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LateInterestConfigError";
  }
}

const DAY_MS = 86_400_000;
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAYS_PER_YEAR = 365;

/** Días desde 1970 (UTC). Valida que la fecha exista: `2026-02-30` no. */
function toDayNumber(day: string): number {
  const m = ISO_DAY.exec(day);
  if (!m) throw new RangeError(`Fecha inválida: ${day}`);
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (new Date(ms).toISOString().slice(0, 10) !== day) throw new RangeError(`Fecha inválida: ${day}`);
  return ms / DAY_MS;
}

function fromDayNumber(n: number): string {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

/** Último día del mes de `day`, como número de día. */
function endOfMonth(dayNumber: number): number {
  const d = new Date(dayNumber * DAY_MS);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0) / DAY_MS;
}

function parsePct(value: string, label: string, { allowZero }: { allowZero: boolean }): Dec {
  if (!/^\d{1,3}(\.\d{1,10})?$/.test(value.trim())) {
    throw new LateInterestConfigError(`${label} inválida: ${value}`);
  }
  const pct = new Dec(value.trim());
  if (pct.gt(100) || (allowZero ? pct.lt(0) : pct.lte(0))) {
    throw new LateInterestConfigError(`${label} fuera de rango: ${value}`);
  }
  return pct.div(100);
}

function assertPesos(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} debe ser un entero de pesos no negativo: ${value}`);
  }
}

function checkDays({ dueDay, graceDay }: Pick<LateInterestTerms, "dueDay" | "graceDay">): void {
  if (!Number.isInteger(dueDay) || !Number.isInteger(graceDay) || dueDay < 1 || graceDay < dueDay || graceDay > 28) {
    throw new LateInterestConfigError(`Días de vencimiento (${dueDay}) y de gracia (${graceDay}) inválidos.`);
  }
}

/** La corrección vigente el día `day`: la de `from` más reciente ≤ day (a igual fecha, la última de la lista). */
function correctionAt(corrections: readonly RateCorrection[] | undefined, day: string): RateCorrection | undefined {
  let found: RateCorrection | undefined;
  for (const c of corrections ?? []) {
    if (c.from <= day && (!found || c.from >= found.from)) found = c;
  }
  return found;
}

/** Tasa del proyecto vigente el día `day` (con sus correcciones). */
function projectRate(terms: LateInterestTerms, day: string): Dec {
  const corrected = correctionAt(terms.rateCorrections, day);
  const value = corrected?.ratePct ?? terms.annualRatePct;
  if (value === null) {
    throw new LateInterestConfigError("La tasa de mora del proyecto no está registrada.");
  }
  return parsePct(value, "La tasa de mora del proyecto", { allowZero: true });
}

/** IBC vigente el día `day` del mes `month` (con sus correcciones). Sin el IBC del mes, falla. */
function ibcAt(terms: LateInterestTerms, month: string, day: string): Dec {
  const base = terms.ibcByMonth.get(month);
  if (base === undefined) throw new MissingIbcError(month);
  const value = correctionAt(terms.ibcCorrections?.get(month), day)?.ratePct ?? base;
  return parsePct(value, `El IBC de ${month}`, { allowZero: false });
}

/** Días (como número) en que empieza a regir una corrección dentro de `from`..`to`, sin repetir. */
function breakpoints(terms: LateInterestTerms, month: string, from: number, to: number): number[] {
  const days = [...(terms.ibcCorrections?.get(month) ?? []), ...(terms.rateCorrections ?? [])]
    .map((c) => toDayNumber(c.from))
    .filter((d) => d > from && d <= to);
  return [...new Set(days)].sort((a, b) => a - b);
}

/** Días de vencimiento y de gracia que rigen para el periodo (con sus correcciones). */
export function feeDaysFor(
  period: string,
  terms: Pick<LateInterestTerms, "dueDay" | "graceDay" | "feeDayCorrections">,
): { dueDay: number; graceDay: number } {
  let days = { dueDay: terms.dueDay, graceDay: terms.graceDay };
  let from = "";
  for (const c of terms.feeDayCorrections ?? []) {
    if (c.from <= period && c.from >= from) {
      days = { dueDay: c.dueDay, graceDay: c.graceDay };
      from = c.from;
    }
  }
  return days;
}

/** Vencimiento y último día sin mora de una cuota del periodo dado. */
export function feeDates(
  period: string,
  terms: Pick<LateInterestTerms, "dueDay" | "graceDay" | "feeDayCorrections" | "usage">,
) {
  if (!period.endsWith("-01")) throw new RangeError(`El periodo debe ser el día 1: ${period}`);
  const days = feeDaysFor(period, terms);
  checkDays(days);
  if (terms.usage) terms.usage.feeDays = true;
  const first = toDayNumber(period);
  return {
    dueDate: fromDayNumber(first + days.dueDay - 1),
    graceUntil: fromDayNumber(first + days.graceDay - 1),
  };
}

/**
 * Factor de mora de los días `start`..`end` (ambos incluidos): suma, por cada
 * tramo, de diaria × días (interés simple). Los tramos son los meses, partidos
 * además donde empieza a regir una corrección. Multiplicado por el capital
 * vencido pendiente da la mora.
 */
function interestFactor(start: number, end: number, terms: LateInterestTerms): Dec {
  let factor = new Dec(0);
  let cursor = start;
  while (cursor <= end) {
    const monthEnd = Math.min(endOfMonth(cursor), end);
    const month = fromDayNumber(cursor).slice(0, 7);
    const cuts = [...breakpoints(terms, month, cursor, monthEnd), monthEnd + 1];
    for (const next of cuts) {
      const day = fromDayNumber(cursor);
      const rate = projectRate(terms, day);
      const cap = ibcAt(terms, month, day).times("1.5");
      if (terms.usage) {
        terms.usage.lateRate = true;
        terms.usage.ibcMonths.add(month);
      }
      const annual = Dec.min(rate, cap);
      const daily = annual.plus(1).pow(new Dec(1).div(DAYS_PER_YEAR)).minus(1);
      factor = factor.plus(daily.times(next - cursor));
      cursor = next;
    }
  }
  return factor;
}

/**
 * Mora total causada por una cuota hasta `asOf` (incluido), en pesos enteros:
 * lo causado desde el vencimiento, sin descontar lo ya pagado de mora.
 *
 * Cada abono a capital deja de causar mora el día en que se pagó; si se pagó
 * dentro de la gracia, esa parte no causa mora. El resto del capital la causa
 * hasta `asOf` si `asOf` es posterior a la gracia.
 */
export function lateInterest(fee: InterestFee, asOf: string, terms: LateInterestTerms): number {
  assertPesos(fee.capital, "El capital");
  const today = toDayNumber(asOf);
  const { dueDate, graceUntil } = feeDates(fee.period, terms);
  if (fee.kind !== "ordinary") return 0;

  // Una cuota creada al asignar el lote no causa mora antes de la asignación.
  const assigned = fee.assignedOn ? toDayNumber(fee.assignedOn) : null;
  const start = Math.max(toDayNumber(dueDate) + 1, assigned === null ? 0 : assigned + 1);
  const grace = Math.max(toDayNumber(graceUntil), assigned ?? 0);

  const payments = fee.capitalPayments
    .map((p) => {
      assertPesos(p.amount, "El abono");
      const date = toDayNumber(p.date);
      if (date > today) throw new RangeError(`Abono posterior a la fecha de cálculo: ${p.date}`);
      return { date, amount: p.amount };
    })
    .sort((a, b) => a.date - b.date);

  let total = new Dec(0);
  let remaining = fee.capital;
  for (const payment of payments) {
    const portion = Math.min(payment.amount, remaining);
    remaining -= portion;
    if (portion > 0 && payment.date > grace) {
      total = total.plus(new Dec(portion).times(interestFactor(start, payment.date, terms)));
    }
  }
  if (remaining > 0 && today > grace) {
    total = total.plus(new Dec(remaining).times(interestFactor(start, today, terms)));
  }
  return total.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
}
