import Decimal from "decimal.js";

/** Decimal exacto, sin float: la división por (1 + tarifa) se redondea una sola vez al peso. */
const Dec = Decimal.clone({ precision: 60, rounding: Decimal.ROUND_HALF_UP });

/** Tarifa en %, con hasta dos decimales (`19`, `19.00`, `5.5`), como la guarda la base (`decimal(5,2)`). */
const RATE_PATTERN = /^\d{1,3}(\.\d{1,2})?$/;

export type VatSplit = {
  /** Base gravable en pesos. */
  base: number;
  /** IVA en pesos: siempre `total - base`. */
  vat: number;
};

/**
 * Separa el IVA de un valor que ya lo incluye: base = total / (1 + tarifa),
 * redondeada al peso más cercano (mitad hacia arriba); IVA = total - base.
 * El total nunca cambia: base + IVA = total, siempre.
 */
export function splitVat(total: number, ratePct: string): VatSplit {
  if (!Number.isSafeInteger(total) || total < 0) {
    throw new RangeError("El valor con IVA debe ser un entero de pesos mayor o igual a cero.");
  }
  if (!RATE_PATTERN.test(ratePct)) throw new RangeError(`Tarifa de IVA inválida: ${ratePct}`);
  const rate = new Dec(ratePct);
  if (rate.gt(100)) throw new RangeError(`Tarifa de IVA inválida: ${ratePct}`);

  const base = new Dec(total).div(rate.div(100).plus(1)).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
  return { base, vat: total - base };
}
