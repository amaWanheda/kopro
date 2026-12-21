import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";

import { balanceTotal, type FeeLedger, lotBalance, lotStatement } from "./balance";
import type { LateInterestTerms } from "./late-interest";

const terms: LateInterestTerms = {
  annualRatePct: "25",
  dueDay: 1,
  graceDay: 5,
  ibcByMonth: new Map([
    ["2026-10", "17.5"],
    ["2026-11", "17.5"],
    ["2026-12", "17.5"],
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

describe("lotStatement: saldo a favor", () => {
  const paidOct = ledger("oct", "2026-10-01", 348_000, {
    createdDay: "2026-09-20",
    payments: [{ date: "2026-10-03", interest: 0, capital: 348_000 }],
  });

  it("se aplica solo a la próxima cuota desde que existe; sin mora si alcanza antes del vencimiento", () => {
    // Saldo a favor del 10/11; la cuota de diciembre se crea el 25/11: cubre 100.000 de capital antes de vencer.
    const dic = ledger("dic", "2026-12-01", 348_000, { createdDay: "2026-11-25" });
    const statement = lotStatement([paidOct, dic], ASOF, terms, [{ date: "2026-11-10", amount: 100_000 }]);
    // Mora del 2 al 18 de diciembre solo sobre 248.000 (calculada aparte).
    expect(statement.fees).toMatchObject([{ feeId: "dic", capital: 248_000, interest: 2_578, creditApplied: 100_000 }]);
    expect(statement.credit).toBe(0);
  });

  it("si sobra después de cubrir todo, queda disponible", () => {
    const dic = ledger("dic", "2026-12-01", 348_000, { createdDay: "2026-11-25" });
    const statement = lotStatement([paidOct, dic], ASOF, terms, [{ date: "2026-11-10", amount: 400_000 }]);
    expect(statement).toMatchObject({ fees: [], credit: 52_000, overpaidInterest: [], overpaidCapital: [] });
  });

  it("sin cuotas pendientes, todo el saldo a favor sigue disponible", () => {
    expect(lotStatement([paidOct], ASOF, terms, [{ date: "2026-11-10", amount: 7_000 }])).toMatchObject({ fees: [], credit: 7_000, overpaidInterest: [], overpaidCapital: [] });
  });

  it("a una cuota vencida que aparece después, primero cubre la mora causada hasta ese día y luego capital", () => {
    // Cuota de octubre creada tarde (10/12). Saldo a favor de 100.000 desde el 10/11.
    const late = ledger("oct", "2026-10-01", 348_000, { createdDay: "2026-12-10" });
    const statement = lotStatement([late], ASOF, terms, [{ date: "2026-11-10", amount: 100_000 }]);
    // Al 10/12: mora 14.897 y capital 85.103. Al 18/12 queda mora 1.286 (calculado aparte).
    expect(statement.fees).toMatchObject([{ capital: 262_897, interest: 1_286, creditApplied: 100_000 }]);
  });

  it("varios saldos a favor se usan del más antiguo y pasan de una cuota a la siguiente", () => {
    const nov = ledger("nov", "2026-11-01", 50_000, { createdDay: "2026-10-20" });
    const dic = ledger("dic", "2026-12-01", 50_000, { createdDay: "2026-11-20" });
    const statement = lotStatement([dic, nov], ASOF, terms, [
      { date: "2026-10-25", amount: 30_000 },
      { date: "2026-10-01", amount: 40_000 },
    ]);
    // Noviembre: 40.000 + 10.000. Diciembre: 20.000.
    expect(statement.fees).toMatchObject([{ feeId: "dic", capital: 30_000, creditApplied: 20_000 }]);
    expect(statement.credit).toBe(0);
  });

  describe("con varias cuotas vencidas: primero toda la mora, luego capital", () => {
    const created = (id: string, period: string, createdDay: string) => ledger(id, period, 348_000, { createdDay });
    const three = [
      created("dic", "2026-12-01", "2026-11-20"),
      created("oct", "2026-10-01", "2026-09-20"),
      created("nov", "2026-11-01", "2026-10-20"),
    ];

    it("cubre la mora de las tres y solo el excedente va al capital de la más antigua", () => {
      // Al 10/12 la mora es 14.897 + 8.300 + 1.915 = 25.112; los 24.888 restantes van a capital de octubre.
      const statement = lotStatement(three, ASOF, terms, [{ date: "2026-12-10", amount: 50_000 }]);
      expect(statement.fees).toMatchObject([
        { feeId: "oct", capital: 323_112, interest: 1_581, creditApplied: 39_785 },
        { feeId: "nov", capital: 348_000, interest: 1_702, creditApplied: 8_300 },
        { feeId: "dic", capital: 348_000, interest: 1_703, creditApplied: 1_915 },
      ]);
      expect(statement.credit).toBe(0);
    });

    it("si no alcanza para la mora total, no toca el capital: mora de la más antigua a la más nueva", () => {
      const statement = lotStatement(three, ASOF, terms, [{ date: "2026-12-10", amount: 20_000 }]);
      expect(statement.fees).toMatchObject([
        { feeId: "oct", capital: 348_000, interest: 16_600 - 14_897, creditApplied: 14_897 },
        { feeId: "nov", capital: 348_000, interest: 10_002 - 5_103, creditApplied: 5_103 },
        { feeId: "dic", capital: 348_000, interest: 3_618, creditApplied: 0 },
      ]);
    });
  });

  it("no usa un saldo a favor posterior a la fecha del cálculo", () => {
    const dic = ledger("dic", "2026-12-01", 348_000, { createdDay: "2026-11-25" });
    const statement = lotStatement([dic], ASOF, terms, [{ date: "2026-12-19", amount: 100_000 }]);
    expect(statement.fees).toMatchObject([{ capital: 348_000, creditApplied: 0 }]);
    expect(statement.credit).toBe(0);
  });

  it("las extraordinarias también reciben saldo a favor, sin mora", () => {
    const extra = ledger("ext", "2026-11-01", 120_000, { kind: "extraordinary", createdDay: "2026-11-15" });
    const statement = lotStatement([extra], ASOF, terms, [{ date: "2026-11-10", amount: 20_000 }]);
    expect(statement.fees).toMatchObject([{ capital: 100_000, interest: 0, creditApplied: 20_000 }]);
  });

  it("rechaza saldos a favor que no son pesos enteros positivos", () => {
    for (const amount of [0, -1, 10.5]) {
      expect(() => lotStatement([], ASOF, terms, [{ date: "2026-11-10", amount }])).toThrow(RangeError);
    }
  });
});

describe("lotStatement: saldo a favor por ajuste (mora pagada de más)", () => {
  const termsSep: LateInterestTerms = { ...terms, ibcByMonth: new Map([["2026-09", "17.5"], ...terms.ibcByMonth]) };
  /** Interés simple al 25 % EA por `days` días, redondeado una vez (cálculo aparte, como oráculo). */
  const simple = (capital: number, days: number) =>
    new Decimal(1.25).pow(new Decimal(1).div(365)).minus(1).times(capital).times(days).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();

  // Septiembre de $500.000 pagada 30 días tarde (1/10): su mora sobre 500.000 y 400.000 de capital.
  // Luego la administración la baja $100.000 desde el origen: la mora pagada queda de más.
  const paidInterest = simple(500_000, 30);
  const surplus = paidInterest - simple(400_000, 30);
  const sep = ledger("sep", "2026-09-01", 500_000, {
    adjustments: -100_000,
    createdDay: "2026-09-01",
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

  it("con él, la cuota queda en mora 0, overpaidInterest vacío y el saldo pasa a la siguiente cuota", () => {
    const oct = ledger("oct", "2026-10-01", 500_000, { createdDay: "2026-10-01" });
    const credit = { date: "2026-10-15", amount: surplus, refund: { feeId: "sep", capital: 0, interest: surplus } };
    const statement = lotStatement([sep, oct], "2026-10-15", termsSep, [credit]);
    expect(statement.overpaidInterest).toEqual([]);
    expect(statement.credit).toBe(0);
    // Septiembre no debe nada; octubre recibe todo el saldo a favor en su mora (14 días).
    expect(statement.fees).toEqual([
      expect.objectContaining({ feeId: "oct", capital: 500_000, interest: simple(500_000, 14) - surplus, creditApplied: surplus }),
    ]);
    // Más tarde, septiembre sigue sin deber mora: lo devuelto no se le vuelve a cobrar.
    expect(lotStatement([sep, oct], "2026-12-18", termsSep, [credit]).fees.map((f) => f.feeId)).toEqual(["oct"]);
  });

  it("se imputa con la regla global: primero la mora de todas las cuotas y luego el capital de la más antigua", () => {
    const bigPaid = simple(50_000_000, 30);
    const bigSurplus = bigPaid - simple(40_000_000, 30);
    const big = ledger("sep", "2026-09-01", 50_000_000, {
      adjustments: -10_000_000,
      createdDay: "2026-09-01",
      payments: [{ date: "2026-10-01", interest: bigPaid, capital: 40_000_000 }],
    });
    const oct = ledger("oct", "2026-10-01", 300_000, { createdDay: "2026-10-01" });
    const nov = ledger("nov", "2026-11-01", 300_000, { createdDay: "2026-11-01" });
    const statement = lotStatement([nov, big, oct], "2026-11-15", termsSep, [
      { date: "2026-11-15", amount: bigSurplus, refund: { feeId: "sep", capital: 0, interest: bigSurplus } },
    ]);
    const octInterest = simple(300_000, 45);
    const novInterest = simple(300_000, 14);
    const toCapital = bigSurplus - octInterest - novInterest;
    expect(toCapital).toBeGreaterThan(0);
    expect(toCapital).toBeLessThan(300_000);
    expect(statement.overpaidInterest).toEqual([]);
    expect(statement.fees.map((f) => [f.feeId, f.capital, f.interest, f.creditApplied])).toEqual([
      ["oct", 300_000 - toCapital, 0, octInterest + toCapital],
      ["nov", 300_000, 0, novInterest],
    ]);
  });

  it("un saldo a favor de pago (sin cuota de origen) no devuelve mora a ninguna cuota", () => {
    const statement = lotStatement([sep], "2026-10-15", termsSep, [{ date: "2026-10-15", amount: surplus }]);
    expect(statement.overpaidInterest).toHaveLength(1);
    expect(statement.credit).toBe(surplus);
  });
});

describe("lotStatement: saldo a favor por ajuste con capital pagado de más", () => {
  const termsSep: LateInterestTerms = { ...terms, ibcByMonth: new Map([["2026-09", "17.5"], ...terms.ibcByMonth]) };
  const simple = (capital: number, days: number) =>
    new Decimal(1.25).pow(new Decimal(1).div(365)).minus(1).times(capital).times(days).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();

  // Septiembre de $500.000 pagada completa el 1/10 (30 días tarde, con su mora); luego se baja a $400.000.
  const paidInterest = simple(500_000, 30);
  const interestSurplus = paidInterest - simple(400_000, 30);
  const sep = ledger("sep", "2026-09-01", 500_000, {
    adjustments: -100_000,
    createdDay: "2026-09-01",
    payments: [{ date: "2026-10-01", interest: paidInterest, capital: 500_000 }],
  });
  const oct = ledger("oct", "2026-10-01", 500_000, { createdDay: "2026-10-01" });

  it("sin el saldo a favor, informa el capital y la mora pagados de más, sin mostrar negativos", () => {
    const statement = lotStatement([sep], "2026-10-15", termsSep);
    expect(statement.overpaidCapital).toEqual([{ feeId: "sep", amount: 100_000, paidCapital: 500_000, capital: 400_000 }]);
    expect(statement.overpaidInterest).toEqual([
      { feeId: "sep", amount: interestSurplus, paidInterest, accruedInterest: simple(400_000, 30) },
    ]);
    expect(statement.fees).toEqual([]);
  });

  it("con él, la cuota queda en 0 sin contarse dos veces y el saldo va a la próxima cuota con la imputación global", () => {
    const amount = 100_000 + interestSurplus;
    const credit = { date: "2026-10-15", amount, refund: { feeId: "sep", capital: 100_000, interest: interestSurplus } };
    const statement = lotStatement([sep, oct], "2026-10-15", termsSep, [credit]);
    expect(statement.overpaidCapital).toEqual([]);
    expect(statement.overpaidInterest).toEqual([]);
    expect(statement.credit).toBe(0);
    // Primero la mora de octubre (14 días), luego su capital.
    const octInterest = simple(500_000, 14);
    expect(statement.fees).toEqual([
      expect.objectContaining({ feeId: "oct", capital: 500_000 - (amount - octInterest), interest: 0, creditApplied: amount }),
    ]);
    // Meses después, septiembre sigue en 0: ni capital ni mora pendientes, ni negativos.
    const later = lotStatement([sep, oct], "2026-12-18", termsSep, [credit]);
    expect(later.fees.map((f) => f.feeId)).toEqual(["oct"]);
    expect(later.overpaidCapital).toEqual([]);
    expect(later.overpaidInterest).toEqual([]);
  });

  it("pago parcial de capital: solo lo pagado por encima del capital nuevo queda a favor", () => {
    const partial = ledger("sep", "2026-09-01", 500_000, {
      adjustments: -400_000,
      createdDay: "2026-09-01",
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

