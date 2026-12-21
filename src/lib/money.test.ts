import { describe, expect, it } from "vitest";

import { centsToCop, copToCents, formatCOP, formatCOPCompact, MAX_COP_FOR_CENTS } from "./money";

describe("formatCOP", () => {
  it("usa punto como separador de miles y sin decimales", () => {
    expect(formatCOP(1234567)).toBe("$1.234.567");
  });

  it("formatea cero", () => {
    expect(formatCOP(0)).toBe("$0");
  });

  it("agrupa montos de cuatro cifras", () => {
    expect(formatCOP(1000)).toBe("$1.000");
  });

  it("formatea negativos (saldos a favor) con el signo antes del símbolo", () => {
    expect(formatCOP(-250000)).toBe("-$250.000");
  });

  it("acepta bigint, incluso por encima de Number.MAX_SAFE_INTEGER", () => {
    expect(formatCOP(9_007_199_254_740_993n)).toBe("$9.007.199.254.740.993");
  });

  it("acepta bigint negativo", () => {
    expect(formatCOP(-5000n)).toBe("-$5.000");
  });

  it("rechaza montos con decimales", () => {
    expect(() => formatCOP(1000.5)).toThrow(RangeError);
  });

  it("rechaza NaN e infinito", () => {
    expect(() => formatCOP(Number.NaN)).toThrow(RangeError);
    expect(() => formatCOP(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it("rechaza enteros fuera del rango seguro como number", () => {
    expect(() => formatCOP(Number.MAX_SAFE_INTEGER + 2)).toThrow(RangeError);
  });
});

describe("formatCOPCompact", () => {
  it("usa millones con un decimal", () => {
    expect(formatCOPCompact(12_500_000)).toBe("$12,5 M");
  });

  it("usa miles", () => {
    expect(formatCOPCompact(850_000)).toBe("$850 mil");
  });

  it("usa miles de millones", () => {
    expect(formatCOPCompact(1_200_000_000)).toBe("$1,2 mil M");
  });

  it("deja los montos pequeños completos", () => {
    expect(formatCOPCompact(999)).toBe("$999");
  });

  it("conserva el signo negativo", () => {
    expect(formatCOPCompact(-3_000_000)).toBe("-$3 M");
  });

  it("rechaza decimales", () => {
    expect(() => formatCOPCompact(10.1)).toThrow(RangeError);
  });
});

describe("copToCents", () => {
  it("multiplica por 100", () => {
    expect(copToCents(348000)).toBe(34_800_000);
    expect(copToCents(24900)).toBe(2_490_000);
  });

  it("acepta el mínimo de un peso", () => {
    expect(copToCents(1)).toBe(100);
  });

  it("acepta bigint", () => {
    expect(copToCents(5000n)).toBe(500_000);
  });

  it("acepta el máximo cuyo resultado sigue siendo un entero seguro", () => {
    expect(MAX_COP_FOR_CENTS).toBe(90_071_992_547_409);
    expect(copToCents(MAX_COP_FOR_CENTS)).toBe(9_007_199_254_740_900);
    expect(Number.isSafeInteger(copToCents(MAX_COP_FOR_CENTS))).toBe(true);
  });

  it("rechaza montos cuyo valor en centavos no sería exacto", () => {
    expect(() => copToCents(MAX_COP_FOR_CENTS + 1)).toThrow(RangeError);
    expect(() => copToCents(BigInt(Number.MAX_SAFE_INTEGER))).toThrow(RangeError);
  });

  it("no arrastra errores de coma flotante (p. ej. 1.005 × 100)", () => {
    // Con float, 0.07 * 100 = 7.000000000000001; aquí los decimales no entran.
    expect(() => copToCents(0.07)).toThrow(RangeError);
    expect(() => copToCents(1.005)).toThrow(RangeError);
  });

  it("rechaza cero, negativos, NaN e infinito", () => {
    expect(() => copToCents(0)).toThrow(RangeError);
    expect(() => copToCents(-1)).toThrow(RangeError);
    expect(() => copToCents(-5000n)).toThrow(RangeError);
    expect(() => copToCents(Number.NaN)).toThrow(RangeError);
    expect(() => copToCents(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe("centsToCop", () => {
  it("divide por 100", () => {
    expect(centsToCop(34_800_000)).toBe(348000);
    expect(centsToCop(100)).toBe(1);
    expect(centsToCop(0)).toBe(0);
  });

  it("es el inverso de copToCents", () => {
    for (const amount of [1, 999, 348000, MAX_COP_FOR_CENTS]) {
      expect(centsToCop(copToCents(amount))).toBe(amount);
    }
  });

  it("rechaza fracciones de peso", () => {
    expect(() => centsToCop(150)).toThrow(RangeError);
    expect(() => centsToCop(1)).toThrow(RangeError);
  });

  it("rechaza negativos, decimales y valores no seguros", () => {
    expect(() => centsToCop(-100)).toThrow(RangeError);
    expect(() => centsToCop(100.5)).toThrow(RangeError);
    expect(() => centsToCop(Number.MAX_SAFE_INTEGER + 1)).toThrow(RangeError);
  });
});
