import Decimal from "decimal.js";

/**
 * Tope de usura: la tasa de mora no puede pasar de 1,5 veces el interés
 * bancario corriente (IBC) certificado por la Superfinanciera (art. 305 del
 * Código Penal y art. 884 del Código de Comercio). Texto exacto, nunca float.
 */
export const USURY_CAP_MULTIPLIER = "1.5";

/** Decimales de la tasa de mora en % efectivo anual. */
const LATE_RATE_DECIMALS = 2;

/** Precisión propia: no toca la configuración global de decimal.js. */
const Dec = Decimal.clone({ precision: 60, rounding: Decimal.ROUND_HALF_UP });

/**
 * Tasa de mora de un mes en % efectivo anual: siempre el máximo legal,
 * 1,5 × IBC, redondeado a dos decimales (mitad hacia arriba). Exacta:
 * `"19.51"` → `"29.27"` (29,265 → 29,27).
 */
export function lateRateFromIbc(ibcPct: string): string {
  return new Dec(ibcPct)
    .times(USURY_CAP_MULTIPLIER)
    .toDecimalPlaces(LATE_RATE_DECIMALS, Decimal.ROUND_HALF_UP)
    .toFixed();
}
