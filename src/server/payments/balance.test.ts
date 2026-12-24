import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";

import { balanceTotal, type FeeLedger, lotBalance, lotStatement } from "./balance";
import type { LateInterestTerms } from "./late-interest";

// IBC de 16,6667 %: tasa de mora 1,5 × IBC = 25,00 % EA (redondeada a dos decimales).
const terms: LateInterestTerms = {
  dueDay: 1,
  graceDay: 5,
  ibcByMonth: new Map([
    ["2026-10", "16.6667"],
    ["2026-11", "16.6667"],
    ["2026-12", "16.6667"],
  ]),
};

const ledger = (id: string, period: string, amount: number, over: Partial<FeeLedger> = {}): FeeLedger => ({
  id,
  period,
  kind: "ordinary",
  amount,
  adjustments: 0,
  payments: [],
  ...over,
});

const ASOF = "2026-12-18";

describe("lotBalance", () => {
  it("capital y mora por cuota, de la más antigua a la más nueva, con vencimiento y gracia", () => {
    const balance = lotBalance(
      [ledger("dic", "2026-12-01", 348_000), ledger("oct", "2026-10-01", 348_000), ledger("nov", "2026-11-01", 348_000)],
      ASOF,
      terms,
    );
    expect(balance).toEqual([
      { feeId: "oct", period: "2026-10-01", kind: "ordinary", capital: 348_000, interest: 16_600, dueDate: "2026-10-01", graceUntil: "2026-10-05", creditApplied: 0 },
      { feeId: "nov", period: "2026-11-01", kind: "ordinary", capital: 348_000, interest: 10_002, dueDate: "2026-11-01", graceUntil: "2026-11-05", creditApplied: 0 },
      { feeId: "dic", period: "2026-12-01", kind: "ordinary", capital: 348_000, interest: 3_618, dueDate: "2026-12-01", graceUntil: "2026-12-05", creditApplied: 0 },
    ]);
    expect(balanceTotal(balance)).toEqual({ capital: 1_044_000, interest: 30_220, total: 1_074_220 });
  });

  it("descuenta lo pagado de capital y de mora; la mora sigue sobre el capital pendiente", () => {
    // El 10 de noviembre pagó 5.000 de mora y 100.000 de capital de octubre.
    const oct = ledger("oct", "2026-10-01", 348_000, {
      payments: [{ date: "2026-11-10", interest: 5_000, capital: 100_000 }],
    });
    // Causada: 100.000 del 2/10 al 10/11 + 248.000 del 2/10 al 18/12 = 14.276 (una vez), menos 5.000.
    expect(lotBalance([oct], ASOF, terms)).toMatchObject([{ capital: 248_000, interest: 9_276 }]);
  });

  it("una cuota pagada completa no aparece; un sobrepago no da saldo a favor", () => {
    const paid = ledger("oct", "2026-10-01", 348_000, {
      payments: [{ date: "2026-10-03", interest: 0, capital: 348_000 }],
    });
    const over = ledger("nov", "2026-11-01", 100, { payments: [{ date: "2026-11-02", interest: 0, capital: 500 }] });
    expect(lotBalance([paid, over], ASOF, terms)).toEqual([]);
  });

  it("los ajustes de la cuota cambian su capital desde el origen", () => {
    const [line] = lotBalance([ledger("dic", "2026-12-01", 348_000, { adjustments: -48_000 })], "2026-12-31", terms);
    expect(line).toMatchObject({ capital: 300_000, interest: 5_504 });
  });

  it("un ajuste negativo baja la mora desde el origen; si la ya pagada la supera, lo informa", () => {
    const oct = ledger("oct", "2026-10-01", 348_000, {
      payments: [{ date: "2026-11-10", interest: 9_000, capital: 0 }],
    });
    // Sin ajuste: 348.000 del 2/10 al 18/12 = 16.600 causada, menos 9.000 pagada.
    expect(lotStatement([oct], ASOF, terms)).toMatchObject({ fees: [{ interest: 7_600 }], overpaidInterest: [] });
    // Con −248.000 desde el origen: 100.000 × 78 días = 4.770 causada, y ya pagó 9.000.
    const adjusted = { ...oct, adjustments: -248_000 };
    expect(lotStatement([adjusted], ASOF, terms)).toMatchObject({
      fees: [{ capital: 100_000, interest: 0 }],
      overpaidInterest: [{ feeId: "oct", amount: 4_230, paidInterest: 9_000, accruedInterest: 4_770 }],
    });
  });

  it("multa vencida: solo capital, sin mora, aunque falte el IBC de su mes, y con su motivo", () => {
    const [line] = lotBalance([ledger("multa", "2026-06-01", 80_000, { kind: "fine", reason: "Ruido" })], ASOF, terms);
    expect(line).toMatchObject({ capital: 80_000, interest: 0, reason: "Ruido" });
  });

  it("extraordinaria vencida: solo capital", () => {
    const [line] = lotBalance([ledger("ext", "2026-10-01", 200_000, { kind: "extraordinary" })], ASOF, terms);
    expect(line).toMatchObject({ capital: 200_000, interest: 0 });
  });

  it("cuota que solo debe mora sigue en el saldo", () => {
    const oct = ledger("oct", "2026-10-01", 348_000, {
      payments: [{ date: "2026-10-20", interest: 0, capital: 348_000 }],
    });
    const [line] = lotBalance([oct], ASOF, terms);
    expect(line?.capital).toBe(0);
    expect(line?.interest).toBeGreaterThan(0);
  });
});

describe("lotStatement: saldo a favor (no se aplica solo)", () => {
  // Caso real: diciembre de $350.000 pagada el 22/12/2026 con $4.495 de mora; luego un ajuste de −$150.000.
  const dic = ledger("dic", "2026-12-01", 350_000, {
    adjustments: -150_000,
    payments: [{ date: "2026-12-22", interest: 4_495, capital: 350_000 }],
  });
  const ene = ledger("ene", "2027-01-01", 350_000);
  const feb = ledger("feb", "2027-02-01", 400_000);
  const credit = { id: "c1", date: "2026-12-22", amount: 151_927, refund: { feeId: "dic", capital: 150_000, interest: 1_927 } };

  it("caso real: el ajuste deja $151.927 pagados de más (capital 150.000 y mora 1.927)", () => {
    expect(lotStatement([dic], "2026-12-22", terms)).toMatchObject({
      overpaidCapital: [{ feeId: "dic", amount: 150_000 }],
      overpaidInterest: [{ feeId: "dic", amount: 1_927, paidInterest: 4_495, accruedInterest: 2_568 }],
    });
  });

  it("caso real: quedan $151.927 disponibles, enero en $350.000 y febrero en $400.000", () => {
    const statement = lotStatement([dic, ene, feb], "2026-12-23", terms, [credit]);
    expect(statement.fees.map((f) => [f.feeId, f.capital, f.interest, f.creditApplied])).toEqual([
      ["ene", 350_000, 0, 0],
      ["feb", 400_000, 0, 0],
    ]);
    expect(statement.credit).toBe(151_927);
    expect(statement.credits).toEqual([{ creditId: "c1", date: "2026-12-22", amount: 151_927, applied: 0, paidOut: 0, available: 151_927 }]);
    expect(statement).toMatchObject({ overpaidCapital: [], overpaidInterest: [] });
  });

  it("caso real: al aplicarlo, enero queda en $198.073 y hay $0 disponibles", () => {
    const applied = { ...ene, payments: [{ date: "2026-12-23", interest: 0, capital: 151_927, creditId: "c1" }] };
    const statement = lotStatement([dic, applied, feb], "2026-12-23", terms, [credit]);
    expect(statement.fees.map((f) => [f.feeId, f.capital, f.interest, f.creditApplied])).toEqual([
      ["ene", 198_073, 0, 151_927],
      ["feb", 400_000, 0, 0],
    ]);
    expect(statement.credit).toBe(0);
    expect(statement.credits).toEqual([{ creditId: "c1", date: "2026-12-22", amount: 151_927, applied: 151_927, paidOut: 0, available: 0 }]);
  });

  it("mientras no se decida, la cuota se debe completa y la mora corre normal", () => {
    const dicOwed = ledger("dic", "2026-12-01", 348_000);
    const statement = lotStatement([dicOwed], ASOF, terms, [{ id: "c1", date: "2026-11-10", amount: 100_000 }]);
    expect(statement.fees).toMatchObject([{ feeId: "dic", capital: 348_000, interest: 3_618, creditApplied: 0 }]);
    expect(statement.credit).toBe(100_000);
  });

  it("una aplicación cuenta como pago de su cuota desde el día en que se aplica: la mora corre hasta ese día", () => {
    // 100.000 a capital de diciembre el 10/12: mora sobre 348.000 del 2 al 10 y sobre 248.000 del 11 al 18.
    const dicApplied = ledger("dic", "2026-12-01", 348_000, {
      payments: [{ date: "2026-12-10", interest: 0, capital: 100_000, creditId: "c1" }],
    });
    const plain = ledger("dic", "2026-12-01", 348_000, { payments: [{ date: "2026-12-10", interest: 0, capital: 100_000 }] });
    const statement = lotStatement([dicApplied], ASOF, terms, [{ id: "c1", date: "2026-11-10", amount: 100_000 }]);
    expect(statement.fees).toEqual([{ ...lotStatement([plain], ASOF, terms).fees[0], creditApplied: 100_000 }]);
    expect(statement.credit).toBe(0);
  });

  it("una devolución registrada baja lo disponible desde su fecha", () => {
    const credits = [{ id: "c1", date: "2026-11-10", amount: 100_000, paidOut: [{ date: "2026-12-01", amount: 30_000 }] }];
    expect(lotStatement([], "2026-11-30", terms, credits).credit).toBe(100_000);
    expect(lotStatement([], ASOF, terms, credits).credits).toEqual([
      { creditId: "c1", date: "2026-11-10", amount: 100_000, applied: 0, paidOut: 30_000, available: 70_000 },
    ]);
  });

  it("varios saldos a favor: cada uno con su disponible", () => {
    const nov = ledger("nov", "2026-11-01", 50_000, { payments: [{ date: "2026-11-02", interest: 0, capital: 20_000, creditId: "b" }] });
    const statement = lotStatement([nov], ASOF, terms, [
      { id: "b", date: "2026-10-25", amount: 30_000 },
      { id: "a", date: "2026-10-01", amount: 40_000 },
    ]);
    expect(statement.credits.map((c) => [c.creditId, c.available])).toEqual([
      ["a", 40_000],
      ["b", 10_000],
    ]);
    expect(statement.credit).toBe(50_000);
  });

  it("no cuenta un saldo a favor posterior a la fecha del cálculo", () => {
    const statement = lotStatement([], ASOF, terms, [{ id: "c1", date: "2026-12-19", amount: 100_000 }]);
    expect(statement.credit).toBe(0);
    expect(statement.credits).toEqual([]);
  });

  it("rechaza usar más de lo disponible y aplicaciones de un saldo que no existe", () => {
    const over = ledger("dic", "2026-12-01", 348_000, { payments: [{ date: "2026-12-10", interest: 0, capital: 60_000, creditId: "c1" }] });
    const credits = [{ id: "c1", date: "2026-11-10", amount: 100_000, paidOut: [{ date: "2026-12-11", amount: 50_000 }] }];
    expect(() => lotStatement([over], ASOF, terms, credits)).toThrow(RangeError);
    expect(() => lotStatement([over], ASOF, terms)).toThrow(RangeError);
  });

  it("rechaza saldos a favor y devoluciones que no son pesos enteros positivos", () => {
    for (const amount of [0, -1, 10.5]) {
      expect(() => lotStatement([], ASOF, terms, [{ id: "c1", date: "2026-11-10", amount }])).toThrow(RangeError);
      expect(() => lotStatement([], ASOF, terms, [{ id: "c1", date: "2026-11-10", amount: 100, paidOut: [{ date: "2026-11-11", amount }] }])).toThrow(RangeError);
    }
  });
});

describe("lotStatement: saldo a favor por ajuste (mora pagada de más)", () => {
  const termsSep: LateInterestTerms = { ...terms, ibcByMonth: new Map([["2026-09", "16.6667"], ...terms.ibcByMonth]) };
  /** Interés simple al 25 % EA por `days` días, redondeado una vez (cálculo aparte, como oráculo). */
  const simple = (capital: number, days: number) =>
    new Decimal(1.25).pow(new Decimal(1).div(365)).minus(1).times(capital).times(days).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();

  // Septiembre de $500.000 pagada 30 días tarde (1/10): su mora sobre 500.000 y 400.000 de capital.
  // Luego la administración la baja $100.000 desde el origen: la mora pagada queda de más.
  const paidInterest = simple(500_000, 30);
  const surplus = paidInterest - simple(400_000, 30);
  const sep = ledger("sep", "2026-09-01", 500_000, {
    adjustments: -100_000,
    payments: [{ date: "2026-10-01", interest: paidInterest, capital: 400_000 }],
  });

  it("sin el saldo a favor del ajuste, la mora de más se informa (y nunca queda negativa)", () => {
    const statement = lotStatement([sep], "2026-10-15", termsSep);
    expect(surplus).toBeGreaterThan(0);
    expect(statement.overpaidInterest).toEqual([
      { feeId: "sep", amount: surplus, paidInterest, accruedInterest: simple(400_000, 30) },
    ]);
    expect(statement.overpaidCapital).toEqual([]);
    expect(statement.fees).toEqual([]);
  });

  it("con él, la cuota queda en mora 0, overpaidInterest vacío y el saldo queda disponible, sin tocar la siguiente cuota", () => {
    const oct = ledger("oct", "2026-10-01", 500_000);
    const credit = { id: "c1", date: "2026-10-15", amount: surplus, refund: { feeId: "sep", capital: 0, interest: surplus } };
    const statement = lotStatement([sep, oct], "2026-10-15", termsSep, [credit]);
    expect(statement.overpaidInterest).toEqual([]);
    expect(statement.credit).toBe(surplus);
    // Septiembre no debe nada; octubre se debe completa, con su mora (14 días).
    expect(statement.fees).toEqual([
      expect.objectContaining({ feeId: "oct", capital: 500_000, interest: simple(500_000, 14), creditApplied: 0 }),
    ]);
    // Más tarde, septiembre sigue sin deber mora: lo devuelto no se le vuelve a cobrar.
    expect(lotStatement([sep, oct], "2026-12-18", termsSep, [credit]).fees.map((f) => f.feeId)).toEqual(["oct"]);
  });

  it("un saldo a favor de pago (sin cuota de origen) no devuelve mora a ninguna cuota", () => {
    const statement = lotStatement([sep], "2026-10-15", termsSep, [{ id: "c1", date: "2026-10-15", amount: surplus }]);
    expect(statement.overpaidInterest).toHaveLength(1);
    expect(statement.credit).toBe(surplus);
  });
});

describe("lotStatement: saldo a favor por ajuste con capital pagado de más", () => {
  const termsSep: LateInterestTerms = { ...terms, ibcByMonth: new Map([["2026-09", "16.6667"], ...terms.ibcByMonth]) };
  const simple = (capital: number, days: number) =>
    new Decimal(1.25).pow(new Decimal(1).div(365)).minus(1).times(capital).times(days).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();

  // Septiembre de $500.000 pagada completa el 1/10 (30 días tarde, con su mora); luego se baja a $400.000.
  const paidInterest = simple(500_000, 30);
  const interestSurplus = paidInterest - simple(400_000, 30);
  const sep = ledger("sep", "2026-09-01", 500_000, {
    adjustments: -100_000,
    payments: [{ date: "2026-10-01", interest: paidInterest, capital: 500_000 }],
  });
  const oct = ledger("oct", "2026-10-01", 500_000);

  it("sin el saldo a favor, informa el capital y la mora pagados de más, sin mostrar negativos", () => {
    const statement = lotStatement([sep], "2026-10-15", termsSep);
    expect(statement.overpaidCapital).toEqual([{ feeId: "sep", amount: 100_000, paidCapital: 500_000, capital: 400_000 }]);
    expect(statement.overpaidInterest).toEqual([
      { feeId: "sep", amount: interestSurplus, paidInterest, accruedInterest: simple(400_000, 30) },
    ]);
    expect(statement.fees).toEqual([]);
  });

  it("con él, la cuota queda en 0 sin contarse dos veces y el saldo queda disponible", () => {
    const amount = 100_000 + interestSurplus;
    const credit = { id: "c1", date: "2026-10-15", amount, refund: { feeId: "sep", capital: 100_000, interest: interestSurplus } };
    const statement = lotStatement([sep, oct], "2026-10-15", termsSep, [credit]);
    expect(statement.overpaidCapital).toEqual([]);
    expect(statement.overpaidInterest).toEqual([]);
    expect(statement.credit).toBe(amount);
    expect(statement.fees).toEqual([
      expect.objectContaining({ feeId: "oct", capital: 500_000, interest: simple(500_000, 14), creditApplied: 0 }),
    ]);
    // Meses después, septiembre sigue en 0: ni capital ni mora pendientes, ni negativos.
    const later = lotStatement([sep, oct], "2026-12-18", termsSep, [credit]);
    expect(later.fees.map((f) => f.feeId)).toEqual(["oct"]);
    expect(later.overpaidCapital).toEqual([]);
    expect(later.overpaidInterest).toEqual([]);
    expect(later.credit).toBe(amount);
  });

  it("pago parcial de capital: solo lo pagado por encima del capital nuevo queda a favor", () => {
    const partial = ledger("sep", "2026-09-01", 500_000, {
      adjustments: -400_000,
        payments: [{ date: "2026-10-01", interest: paidInterest, capital: 200_000 }],
    });
    expect(lotStatement([partial], "2026-10-15", termsSep)).toMatchObject({
      fees: [],
      overpaidCapital: [{ feeId: "sep", amount: 100_000, paidCapital: 200_000, capital: 100_000 }],
      overpaidInterest: [{ feeId: "sep", amount: paidInterest - simple(100_000, 30) }],
    });
  });

  it("si el capital queda igual o por encima de lo pagado, no hay capital de más", () => {
    const exact = { ...sep, payments: [{ date: "2026-10-01", interest: paidInterest, capital: 400_000 }] };
    expect(lotStatement([exact], "2026-10-15", termsSep).overpaidCapital).toEqual([]);
  });
});

