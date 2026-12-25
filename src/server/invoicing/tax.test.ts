import { describe, expect, it } from "vitest";

import { splitVat } from "./tax";

/** Referencia exacta con enteros: base = round_half_up(total × 100 / (100 + tarifa)), tarifa en centésimas de %. */
function reference(total: bigint, rateHundredths: bigint): bigint {
  const numerator = total * 10_000n;
  const denominator = 10_000n + rateHundredths;
  // Mitad hacia arriba: floor((2n + d) / 2d).
  return (2n * numerator + denominator) / (2n * denominator);
}

describe("splitVat", () => {
  it("separa el 19 % de una cuota de $300.000", () => {
    expect(splitVat(300_000, "19")).toEqual({ base: 252_101, vat: 47_899 });
    expect(splitVat(300_000, "19.00")).toEqual({ base: 252_101, vat: 47_899 });
  });

  it("un peso: la base redondea a 1 y el IVA queda en 0", () => {
    expect(splitVat(1, "19")).toEqual({ base: 1, vat: 0 });
  });

  it("cero pesos", () => {
    expect(splitVat(0, "19")).toEqual({ base: 0, vat: 0 });
  });

  it("una base exactamente en ,5 sube al peso siguiente", () => {
    // 3 / 2 = 1,5 → 2; 4 / 1,6 = 2,5 → 3; 10 / 1,25 = 8 (exacto, sin redondeo).
    expect(splitVat(3, "100")).toEqual({ base: 2, vat: 1 });
    expect(splitVat(4, "60")).toEqual({ base: 3, vat: 1 });
    expect(splitVat(10, "25")).toEqual({ base: 8, vat: 2 });
  });

  it("al 19 %, las bases más cerca de ,5 redondean al peso correcto (sin float)", () => {
    // 47 / 1,19 = 39,4957… → 39; 72 / 1,19 = 60,5042… → 61.
    expect(splitVat(47, "19")).toEqual({ base: 39, vat: 8 });
    expect(splitVat(72, "19")).toEqual({ base: 61, vat: 11 });
    expect(splitVat(166, "19")).toEqual({ base: 139, vat: 27 });
    expect(splitVat(191, "19")).toEqual({ base: 161, vat: 30 });
  });

  it("tarifa 0: todo es base", () => {
    expect(splitVat(348_000, "0")).toEqual({ base: 348_000, vat: 0 });
    expect(splitVat(348_000, "0.00")).toEqual({ base: 348_000, vat: 0 });
  });

  it("montos grandes, hasta el mayor entero seguro, sin perder precisión", () => {
    const max = Number.MAX_SAFE_INTEGER;
    const base = reference(BigInt(max), 1900n);
    expect(splitVat(max, "19")).toEqual({ base: Number(base), vat: max - Number(base) });
    expect(splitVat(1_000_000_000_000, "19")).toEqual({ base: 840_336_134_454, vat: 159_663_865_546 });
  });

  it("base + IVA = valor siempre, y coincide con la referencia entera", () => {
    for (const rate of ["0", "5", "8", "16", "19", "19.5", "33.33", "100"]) {
      const hundredths = BigInt(Math.round(Number(rate) * 100));
      for (let total = 0; total <= 3_000; total += 7) {
        const { base, vat } = splitVat(total, rate);
        expect(base + vat).toBe(total);
        expect(vat).toBeGreaterThanOrEqual(0);
        expect(BigInt(base)).toBe(reference(BigInt(total), hundredths));
      }
    }
  });

  it("rechaza valores y tarifas inválidos", () => {
    expect(() => splitVat(-1, "19")).toThrow(RangeError);
    expect(() => splitVat(1.5, "19")).toThrow(RangeError);
    expect(() => splitVat(100, "-19")).toThrow(RangeError);
    expect(() => splitVat(100, "19.123")).toThrow(RangeError);
    expect(() => splitVat(100, "101")).toThrow(RangeError);
    expect(() => splitVat(100, "abc")).toThrow(RangeError);
  });
});
