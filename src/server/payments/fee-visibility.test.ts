import { describe, expect, it } from "vitest";

import { type FeeLedger, lotStatement } from "./balance";
import { advanceCharge, isFeeVisible, residentView } from "./fee-visibility";
import type { LateInterestTerms } from "./late-interest";

// IBC de 16,6667 %: tasa de mora 1,5 × IBC = 25,00 % EA (redondeada a dos decimales).
const terms: LateInterestTerms = {
  dueDay: 1,
  graceDay: 5,
  ibcByMonth: new Map([
    ["2026-12", "16.6667"],
    ["2027-01", "16.6667"],
    ["2027-02", "16.6667"],
    ["2027-03", "16.6667"],
  ]),
};

const WINDOW = 5;

const ledger = (id: string, period: string, amount: number, over: Partial<FeeLedger> = {}): FeeLedger => ({
  id,
  period,
  kind: "ordinary",
  amount,
  adjustments: 0,
  payments: [],
  ...over,
});

/** Cuota pagada completa el día `on` (por defecto, el día en que vence). */
const paid = (id: string, period: string, amount: number, on = period) =>
  ledger(id, period, amount, { payments: [{ date: on, interest: 0, capital: amount }] });

/** Seis cuotas generadas de diciembre 2026 a mayo 2027. */
const sixFees = (paidDecember: boolean) => [
  paidDecember ? paid("dic", "2026-12-01", 300_000) : ledger("dic", "2026-12-01", 300_000),
  ledger("ene", "2027-01-01", 300_000),
  ledger("feb", "2027-02-01", 300_000),
  ledger("mar", "2027-03-01", 300_000),
  ledger("abr", "2027-04-01", 300_000),
  ledger("may", "2027-05-01", 300_000),
];

const view = (fees: readonly FeeLedger[], today: string, windowDays = WINDOW) => {
  const statement = lotStatement(fees, today, terms);
  return residentView(statement.fees, today, windowDays);
};

describe("isFeeVisible", () => {
  it("visible si vence hoy, antes, o dentro de la ventana; no un día antes del límite", () => {
    expect(isFeeVisible("2027-02-01", "2027-02-01", WINDOW)).toBe(true);
    expect(isFeeVisible("2027-01-01", "2027-02-10", WINDOW)).toBe(true);
    expect(isFeeVisible("2027-02-01", "2027-01-27", WINDOW)).toBe(true); // límite exacto: 5 días antes
    expect(isFeeVisible("2027-02-01", "2027-01-26", WINDOW)).toBe(false); // 6 días antes
  });

  it("febrero: la de marzo aparece el 24 de febrero (año no bisiesto) y el 25 (bisiesto)", () => {
    expect(isFeeVisible("2027-03-01", "2027-02-23", WINDOW)).toBe(false);
    expect(isFeeVisible("2027-03-01", "2027-02-24", WINDOW)).toBe(true);
    expect(isFeeVisible("2028-03-01", "2028-02-24", WINDOW)).toBe(false);
    expect(isFeeVisible("2028-03-01", "2028-02-25", WINDOW)).toBe(true);
  });

  it("cambio de año: la de enero aparece el 27 de diciembre", () => {
    expect(isFeeVisible("2027-01-01", "2026-12-26", WINDOW)).toBe(false);
    expect(isFeeVisible("2027-01-01", "2026-12-27", WINDOW)).toBe(true);
  });

  it("la ventana es un parámetro", () => {
    expect(isFeeVisible("2027-02-01", "2027-01-22", 10)).toBe(true);
    expect(isFeeVisible("2027-02-01", "2027-01-31", 0)).toBe(false);
    expect(isFeeVisible("2027-02-01", "2027-02-01", 0)).toBe(true);
  });

  it("rechaza ventanas o fechas inválidas", () => {
    expect(() => isFeeVisible("2027-02-01", "2027-01-27", -1)).toThrow(RangeError);
    expect(() => isFeeVisible("2027-02-01", "2027-01-27", 1.5)).toThrow(RangeError);
    expect(() => isFeeVisible("2027-02-01", "27/01/2027", WINDOW)).toThrow(RangeError);
  });
});

describe("residentView", () => {
  it("con 6 cuotas generadas, el saldo del portal solo incluye las visibles", () => {
    // 10 de enero: diciembre pagada; solo enero está vencida (sin mora hasta el 5, mora desde el 2).
    const v = view(sixFees(true), "2027-01-10");
    expect(v.fees.map((f) => f.feeId)).toEqual(["ene"]);
    expect(v.capital).toBe(300_000);
    expect(v.interest).toBeGreaterThan(0);
    expect(v.total).toBe(v.capital + v.interest);
    expect(v.advance).toBeNull();
  });

  it("día 5 con todo pagado: no aparece nada y se ofrece adelantar la siguiente", () => {
    const v = view([paid("dic", "2026-12-01", 300_000), paid("ene", "2027-01-01", 300_000), ledger("feb", "2027-02-01", 300_000)], "2027-01-05");
    expect(v.fees).toEqual([]);
    expect(v.total).toBe(0);
    expect(v.advance).toMatchObject({ feeId: "feb", period: "2027-02-01", amount: 300_000 });
  });

  it("5 días antes del vencimiento aparece sin mora; 6 días antes, no", () => {
    const fees = [paid("ene", "2027-01-01", 300_000), ledger("feb", "2027-02-01", 300_000)];
    expect(view(fees, "2027-01-26").fees).toEqual([]);
    const v = view(fees, "2027-01-27");
    expect(v.fees).toMatchObject([{ feeId: "feb", capital: 300_000, interest: 0 }]);
    expect(v.total).toBe(300_000);
    expect(v.advance).toBeNull();
  });

  it("cuota vencida impaga sigue apareciendo con su mora actualizada cada día", () => {
    const fees = [ledger("feb", "2027-02-01", 300_000), ledger("mar", "2027-03-01", 300_000)];
    const day10 = view(fees, "2027-02-10");
    const day11 = view(fees, "2027-02-11");
    expect(day10.fees.map((f) => f.feeId)).toEqual(["feb"]);
    expect(day10.interest).toBeGreaterThan(0);
    expect(day11.interest).toBeGreaterThan(day10.interest);
    expect(day11.advance).toBeNull();
  });

  it("dos cuotas visibles a la vez: la vencida con mora y la próxima sin mora", () => {
    const v = view([ledger("feb", "2027-02-01", 300_000), ledger("mar", "2027-03-01", 300_000)], "2027-02-24");
    expect(v.fees.map((f) => f.feeId)).toEqual(["feb", "mar"]);
    expect(v.fees[1]).toMatchObject({ capital: 300_000, interest: 0 });
    expect(v.total).toBe(600_000 + v.fees[0]!.interest);
  });

  it("cambio de año: el 27 de diciembre aparece la de enero", () => {
    const fees = [paid("dic", "2026-12-01", 300_000), ledger("ene", "2027-01-01", 300_000)];
    expect(view(fees, "2026-12-26").fees).toEqual([]);
    expect(view(fees, "2026-12-27").fees.map((f) => f.feeId)).toEqual(["ene"]);
  });

  it("sin cuotas generadas pendientes: ni saldo ni opción de adelantar", () => {
    expect(view([], "2027-01-10")).toMatchObject({ fees: [], total: 0, advance: null });
    expect(view([paid("ene", "2027-01-01", 300_000)], "2027-01-10")).toMatchObject({ fees: [], advance: null });
  });

  it("adelanta solo la más antigua no pagada; pagada esa, ofrece la siguiente", () => {
    const fees = [paid("ene", "2027-01-01", 300_000), ledger("feb", "2027-02-01", 300_000), ledger("mar", "2027-03-01", 310_000)];
    expect(view(fees, "2027-01-10").advance).toMatchObject({ feeId: "feb", amount: 300_000 });
    const afterAdvance = [fees[0]!, paid("feb", "2027-02-01", 300_000, "2027-01-10"), fees[2]!];
    expect(view(afterAdvance, "2027-01-11").advance).toMatchObject({ feeId: "mar", amount: 310_000 });
  });

  it("el importe a adelantar descuenta lo que la administración ya aplicó del saldo a favor", () => {
    const feb = ledger("feb", "2027-02-01", 300_000, { payments: [{ date: "2027-01-03", interest: 0, capital: 50_000, creditId: "c1" }] });
    const statement = lotStatement([paid("ene", "2027-01-01", 300_000), feb], "2027-01-10", terms, [
      { id: "c1", date: "2027-01-02", amount: 80_000 },
    ]);
    expect(residentView(statement.fees, "2027-01-10", WINDOW).advance).toMatchObject({ feeId: "feb", amount: 250_000 });
    expect(statement.credit).toBe(30_000);
  });

  it("un saldo a favor sin decidir no rebaja el importe a adelantar", () => {
    const statement = lotStatement([paid("ene", "2027-01-01", 300_000), ledger("feb", "2027-02-01", 300_000)], "2027-01-10", terms, [
      { id: "c1", date: "2027-01-03", amount: 50_000 },
    ]);
    expect(residentView(statement.fees, "2027-01-10", WINDOW).advance).toMatchObject({ feeId: "feb", amount: 300_000 });
  });
});

describe("advanceCharge", () => {
  const fees = [paid("ene", "2027-01-01", 300_000), ledger("feb", "2027-02-01", 300_000), ledger("mar", "2027-03-01", 300_000)];

  it("adelantar la siguiente cuota: su monto, sin mora, imputado solo a ella", () => {
    const charge = advanceCharge(view(fees, "2027-01-10"), "feb");
    expect(charge.amount).toBe(300_000);
    expect(charge.items).toMatchObject([{ feeId: "feb", capital: 300_000, interest: 0 }]);
  });

  it("rechaza saltarse un mes", () => {
    expect(() => advanceCharge(view(fees, "2027-01-10"), "mar")).toThrow(/siguiente cuota/);
  });

  it("rechaza adelantar si no hay cuotas generadas por pagar", () => {
    expect(() => advanceCharge(view([paid("ene", "2027-01-01", 300_000)], "2027-01-10"), "feb")).toThrow(/No hay cuotas/);
  });

  it("no se ofrece ni se acepta mientras haya cuotas visibles pendientes", () => {
    const v = view([ledger("ene", "2027-01-01", 300_000), ledger("feb", "2027-02-01", 300_000)], "2027-01-10");
    expect(v.advance).toBeNull();
    expect(() => advanceCharge(v, "feb")).toThrow(/Primero paga/);
  });
});
