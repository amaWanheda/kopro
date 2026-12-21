import { describe, expect, it } from "vitest";

import { allocatePayment, type AllocationItem } from "./allocation";

const item = (feeId: string, period: string, interest: number, capital: number, kind: AllocationItem["kind"] = "ordinary"): AllocationItem => ({
  feeId,
  period,
  kind,
  interest,
  capital,
});

// Octubre, noviembre y diciembre de 2026: valores de entrada cualesquiera de mora y capital.
const OCT = item("oct", "2026-10-01", 16_733, 348_000);
const NOV = item("nov", "2026-11-01", 10_075, 348_000);
const DIC = item("dic", "2026-12-01", 3_636, 348_000);
const ALL = [DIC, OCT, NOV];
const MORA = 16_733 + 10_075 + 3_636;
const TOTAL = MORA + 3 * 348_000;

const paid = (amount: number, items = ALL) =>
  allocatePayment(amount, items).lines.map((l) => [l.feeId, l.interestPaid, l.capitalPaid]);

describe("allocatePayment", () => {
  it("abono exacto: cubre todo, sin sobrante", () => {
    const result = allocatePayment(TOTAL, ALL);
    expect(paid(TOTAL)).toEqual([
      ["oct", 16_733, 348_000],
      ["nov", 10_075, 348_000],
      ["dic", 3_636, 348_000],
    ]);
    expect(result.applied).toBe(TOTAL);
    expect(result.unapplied).toBe(0);
    expect(result.lines.every((l) => l.interestRemaining === 0 && l.capitalRemaining === 0)).toBe(true);
  });

  it("abono que no alcanza a cubrir la mora total: toda a mora, de la más antigua a la más nueva", () => {
    // 20.000 = 16.733 de octubre + 3.267 de noviembre; nada a capital.
    const result = allocatePayment(20_000, ALL);
    expect(result.lines[1]).toEqual({
      feeId: "nov",
      period: "2026-11-01",
      kind: "ordinary",
      interestPaid: 3_267,
      capitalPaid: 0,
      interestRemaining: 6_808,
      capitalRemaining: 348_000,
    });
    expect(paid(20_000)).toEqual([
      ["oct", 16_733, 0],
      ["nov", 3_267, 0],
      ["dic", 0, 0],
    ]);
  });

  it("abono que no cubre la mora de la más antigua", () => {
    expect(paid(10_000)).toEqual([
      ["oct", 10_000, 0],
      ["nov", 0, 0],
      ["dic", 0, 0],
    ]);
  });

  it("abono igual a la mora total: cubre la mora de todas y nada de capital", () => {
    const result = allocatePayment(MORA, ALL);
    expect(paid(MORA)).toEqual([
      ["oct", 16_733, 0],
      ["nov", 10_075, 0],
      ["dic", 3_636, 0],
    ]);
    expect(result.unapplied).toBe(0);
    expect(result.lines.map((l) => l.capitalRemaining)).toEqual([348_000, 348_000, 348_000]);
  });

  it("primero toda la mora; solo el excedente va a capital, de la más antigua a la más nueva", () => {
    // 400.000 − 30.444 de mora = 369.556 a capital: 348.000 de octubre y 21.556 de noviembre.
    expect(paid(400_000)).toEqual([
      ["oct", 16_733, 348_000],
      ["nov", 10_075, 21_556],
      ["dic", 3_636, 0],
    ]);
  });

  it("un peso más que la mora total va al capital de la más antigua", () => {
    expect(paid(MORA + 1)).toEqual([
      ["oct", 16_733, 1],
      ["nov", 10_075, 0],
      ["dic", 3_636, 0],
    ]);
  });

  it("varias cuotas con mora y extraordinarias sin mora: la extraordinaria espera su turno de capital", () => {
    const extOct = item("ext-oct", "2026-10-01", 0, 100_000, "extraordinary");
    const extNov = item("ext-nov", "2026-11-01", 0, 100_000, "extraordinary");
    // Mora 30.444; capital por orden: oct 348.000, ext-oct 100.000, nov 348.000 (le llegan 50.000).
    expect(paid(MORA + 348_000 + 100_000 + 50_000, [extNov, extOct, ...ALL])).toEqual([
      ["oct", 16_733, 348_000],
      ["ext-oct", 0, 100_000],
      ["nov", 10_075, 50_000],
      ["ext-nov", 0, 0],
      ["dic", 3_636, 0],
    ]);
  });

  it("abono menor que la mora con extraordinarias: no toca su capital", () => {
    const extOct = item("ext-oct", "2026-10-01", 0, 100_000, "extraordinary");
    expect(paid(5_000, [extOct, ...ALL])).toEqual([
      ["oct", 5_000, 0],
      ["ext-oct", 0, 0],
      ["nov", 0, 0],
      ["dic", 0, 0],
    ]);
  });

  it("multas: después de la ordinaria y la extraordinaria del mismo periodo, y sin mora", () => {
    const fineNov = item("multa-nov", "2026-11-01", 0, 80_000, "fine");
    const extNov = item("ext-nov", "2026-11-01", 0, 100_000, "extraordinary");
    const fineOct = item("multa-oct", "2026-10-01", 0, 50_000, "fine");
    // Primero toda la mora (30.444); el capital va por periodo: oct, multa-oct, nov, ext-nov, multa-nov, dic.
    const result = paid(MORA + 348_000 + 50_000 + 348_000 + 100_000 + 30_000, [fineNov, DIC, extNov, fineOct, OCT, NOV]);
    expect(result).toEqual([
      ["oct", 16_733, 348_000],
      ["multa-oct", 0, 50_000],
      ["nov", 10_075, 348_000],
      ["ext-nov", 0, 100_000],
      ["multa-nov", 0, 30_000],
      ["dic", 3_636, 0],
    ]);
  });

  it("devuelve lo que sobra sin imputarlo", () => {
    const result = allocatePayment(TOTAL + 1_000, ALL);
    expect(result.applied).toBe(TOTAL);
    expect(result.unapplied).toBe(1_000);
  });

  it("sin cuotas, todo queda sin imputar", () => {
    expect(allocatePayment(5_000, [])).toEqual({ lines: [], applied: 0, unapplied: 5_000 });
  });

  it("cuota que solo debe mora", () => {
    expect(paid(500, [item("oct", "2026-10-01", 800, 0)])).toEqual([["oct", 500, 0]]);
  });

  it.each([0, -1, 10.5, Number.NaN])("rechaza el abono %s", (amount) => {
    expect(() => allocatePayment(amount, ALL)).toThrow(RangeError);
  });

  it("rechaza cuotas con valores inválidos o repetidas", () => {
    expect(() => allocatePayment(1, [item("a", "2026-10-01", -1, 0)])).toThrow(RangeError);
    expect(() => allocatePayment(1, [item("a", "2026-10-01", 0, 1.5)])).toThrow(RangeError);
    expect(() => allocatePayment(1, [OCT, OCT])).toThrow(RangeError);
  });
});
