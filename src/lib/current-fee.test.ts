import { describe, expect, it } from "vitest";

import {
  currentFeeAmount,
  currentFeeChoiceSchema,
  daysInMonth,
  parseCurrentFeeCell,
  periodOf,
  proratedFee,
} from "./current-fee";

// Valores calculados aparte con Python `decimal`: monto × días restantes / días del mes, redondeo al peso (mitad hacia arriba).

describe("daysInMonth y periodOf", () => {
  it.each([
    ["2026-02-10", 28],
    ["2028-02-10", 29],
    ["2100-02-10", 28],
    ["2026-11-30", 30],
    ["2026-12-01", 31],
  ])("%s tiene %i días", (day, days) => {
    expect(daysInMonth(day)).toBe(days);
  });

  it("el periodo es el primer día del mes", () => {
    expect(periodOf("2026-12-18")).toBe("2026-12-01");
  });
});

describe("proratedFee", () => {
  it.each([
    // Alta el día 1: la cuota completa.
    ["2026-12-01", 348_000],
    ["2026-02-01", 348_000],
    ["2028-02-01", 348_000],
    ["2026-11-01", 348_000],
    // Alta el último día: un día (incluido el del alta).
    ["2026-12-31", 11_226],
    ["2026-02-28", 12_429],
    ["2028-02-29", 12_000],
    ["2026-11-30", 11_600],
    // A mitad de mes.
    ["2026-12-18", 157_161],
    ["2026-11-16", 174_000],
    ["2026-02-19", 124_286],
  ])("alta el %s → %i", (day, expected) => {
    expect(proratedFee(348_000, day)).toBe(expected);
  });

  it("redondea una sola vez, la mitad hacia arriba", () => {
    // 15 × 14 / 28 = 7,5.
    expect(proratedFee(15, "2026-02-15")).toBe(8);
  });

  it("rechaza montos que no son enteros positivos", () => {
    expect(() => proratedFee(0, "2026-12-01")).toThrow(RangeError);
    expect(() => proratedFee(1.5, "2026-12-01")).toThrow(RangeError);
  });
});

describe("currentFeeAmount", () => {
  const today = "2026-12-18";
  it("cada opción", () => {
    expect(currentFeeAmount({ option: "full" }, 348_000, today)).toBe(348_000);
    expect(currentFeeAmount({ option: "proportional" }, 348_000, today)).toBe(157_161);
    expect(currentFeeAmount({ option: "none" }, 348_000, today)).toBeNull();
    expect(currentFeeAmount({ option: "manual", amount: 100_000 }, 348_000, today)).toBe(100_000);
    expect(currentFeeAmount({ option: "manual", amount: 348_000 }, 348_000, today)).toBe(348_000);
  });

  it("el monto manual no puede superar la cuota completa", () => {
    expect(() => currentFeeAmount({ option: "manual", amount: 348_001 }, 348_000, today)).toThrow(RangeError);
  });
});

describe("currentFeeChoiceSchema", () => {
  const parse = (input: object) => currentFeeChoiceSchema.safeParse(input);

  it("sin elección → undefined", () => {
    expect(parse({}).data).toBeUndefined();
    expect(parse({ currentFeeOption: "" }).data).toBeUndefined();
  });

  it("opciones y monto manual (entero COP, con o sin puntos)", () => {
    expect(parse({ currentFeeOption: "proportional" }).data).toEqual({ option: "proportional" });
    expect(parse({ currentFeeOption: "manual", currentFeeAmount: "120.000" }).data).toEqual({
      option: "manual",
      amount: 120_000,
    });
  });

  it.each(["", "0", "-5", "120.000,50", "abc"])("rechaza el monto manual %j", (amount) => {
    const result = parse({ currentFeeOption: "manual", currentFeeAmount: amount });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["currentFeeAmount"]);
  });

  it("rechaza una opción desconocida", () => {
    expect(parse({ currentFeeOption: "media" }).error?.issues[0]?.path).toEqual(["currentFeeOption"]);
  });
});

describe("parseCurrentFeeCell (importación)", () => {
  it.each([
    ["completa", { option: "full" }],
    ["Proporcional", { option: "proportional" }],
    [" NINGUNA ", { option: "none" }],
    ["120.000", { option: "manual", amount: 120_000 }],
    ["$ 120000", { option: "manual", amount: 120_000 }],
  ])("%j", (cell, expected) => {
    expect(parseCurrentFeeCell(cell)).toEqual(expected);
  });

  it("vacía → undefined (se usa «ninguna»)", () => {
    expect(parseCurrentFeeCell("  ")).toBeUndefined();
  });

  it.each(["media", "0", "1,5"])("%j es un error", (cell) => {
    expect(parseCurrentFeeCell(cell)).toMatchObject({ error: expect.stringMatching(/cuota_mes_actual/) });
  });
});
