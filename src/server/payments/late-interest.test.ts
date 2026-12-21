import { describe, expect, it } from "vitest";

import {
  feeDates,
  feeDaysFor,
  type InterestFee,
  LateInterestConfigError,
  lateInterest,
  type LateInterestTerms,
  MissingIbcError,
  newRateUsage,
} from "./late-interest";

// Valores esperados calculados aparte con Python `decimal` (60 dígitos), con
// interés simple: capital × Σ_tramos (diaria × días), diaria = (1 + tasa)^(1/365) − 1,
// redondeado una sola vez al peso.

/** IBC de 17,5 %: tope 26,25 %, así que manda la tasa del proyecto (25 %). */
const ibc = (entries: Record<string, string>) => new Map(Object.entries(entries));
const terms = (over: Partial<LateInterestTerms> = {}): LateInterestTerms => ({
  annualRatePct: "25",
  dueDay: 1,
  graceDay: 5,
  ibcByMonth: ibc({
    "2026-10": "17.5",
    "2026-11": "17.5",
    "2026-12": "17.5",
    "2027-01": "17.5",
    "2027-02": "17.5",
    "2027-03": "17.5",
    "2028-02": "17.5",
    "2028-03": "17.5",
  }),
  ...over,
});
const fee = (period: string, capital: number, over: Partial<InterestFee> = {}): InterestFee => ({
  period,
  kind: "ordinary",
  capital,
  capitalPayments: [],
  ...over,
});
const DIC = fee("2026-12-01", 500_000);

describe("lateInterest: gracia y días", () => {
  it("ejemplo de referencia: $500.000, 30 días al 25 % EA = $9.173 (interés simple)", () => {
    expect(lateInterest(DIC, "2026-12-31", terms())).toBe(9_173);
  });

  it("pagada el día 5 (último día de gracia): sin mora", () => {
    expect(lateInterest(DIC, "2026-12-05", terms())).toBe(0);
  });

  it("pagada el día 6: mora desde el día 2, 5 días", () => {
    expect(lateInterest(DIC, "2026-12-06", terms())).toBe(1_529);
  });

  it.each(["2026-11-20", "2026-12-01", "2026-12-02", "2026-12-04"])("al %s aún no hay mora", (asOf) => {
    expect(lateInterest(DIC, asOf, terms())).toBe(0);
  });

  it("los días de vencimiento y gracia salen de los parámetros del proyecto", () => {
    // Vence el 10 y se paga sin mora hasta el 15: el 16 son 6 días (11..16).
    const t = terms({ dueDay: 10, graceDay: 15 });
    expect(lateInterest(DIC, "2026-12-15", t)).toBe(0);
    expect(lateInterest(DIC, "2026-12-16", t)).toBe(lateInterest(DIC, "2026-12-07", terms()));
    expect(feeDates("2026-12-01", t)).toEqual({ dueDate: "2026-12-10", graceUntil: "2026-12-15" });
  });

  it("con gracia igual al vencimiento, la mora corre desde el día siguiente", () => {
    expect(lateInterest(DIC, "2026-12-01", terms({ graceDay: 1 }))).toBe(0);
    expect(lateInterest(DIC, "2026-12-06", terms({ graceDay: 1 }))).toBe(1_529);
  });
});

describe("lateInterest: tasa por tramos mensuales", () => {
  it("cambio de IBC a mitad del retraso: cada mes con su tasa", () => {
    // Noviembre (2..30, 29 días) al 25 %; diciembre (1..10, 10 días) al min(25, 1,5 × 16) = 24 %.
    const t = terms({ ibcByMonth: ibc({ "2026-11": "17.5", "2026-12": "16" }) });
    expect(lateInterest(fee("2026-11-01", 348_000), "2026-12-10", t)).toBe(8_223);
  });

  it("tope legal menor que 25 %: manda 1,5 × IBC", () => {
    const t = terms({ ibcByMonth: ibc({ "2026-12": "15" }) }); // 22,5 %
    expect(lateInterest(DIC, "2026-12-31", t)).toBe(8_342);
    expect(lateInterest(DIC, "2026-12-31", terms({ annualRatePct: "22.5" }))).toBe(8_342);
  });

  it("si la tasa del proyecto es menor que el tope, manda la del proyecto", () => {
    const t = terms({ annualRatePct: "22.5", ibcByMonth: ibc({ "2026-12": "30" }) });
    expect(lateInterest(DIC, "2026-12-31", t)).toBe(8_342);
  });

  it("acepta la tasa con decimales exactos y como texto de la base (`25.0000`)", () => {
    expect(lateInterest(DIC, "2026-12-31", terms({ annualRatePct: "25.0000" }))).toBe(9_173);
  });

  it("año bisiesto: febrero de 2028 tiene 29 días; la tasa diaria sigue sobre 365", () => {
    // 2..29 de febrero (28 días) + 1 de marzo.
    expect(lateInterest(fee("2028-02-01", 500_000), "2028-03-01", terms())).toBe(8_867);
    // En 2027 febrero tiene 28: 2..28 (27 días) + 1 de marzo.
    expect(lateInterest(fee("2027-02-01", 500_000), "2027-03-01", terms())).toBe(8_562);
  });

  it("redondea una sola vez por cuota, no por tramo", () => {
    // Por tramo: 1.773,52 → 1.774 y 589,54 → 590 = 2.364. Una sola vez: 2.363,05 → 2.363.
    const t = terms({ ibcByMonth: ibc({ "2026-11": "17.5", "2026-12": "16" }) });
    expect(lateInterest(fee("2026-11-01", 100_003), "2026-12-10", t)).toBe(2_363);
  });

  it("tasa del proyecto en 0 %: sin mora", () => {
    expect(lateInterest(DIC, "2026-12-31", terms({ annualRatePct: "0" }))).toBe(0);
  });
});

describe("lateInterest: varias cuotas y abonos", () => {
  it("varias cuotas vencidas: cada una desde su propio vencimiento", () => {
    const asOf = "2026-12-18";
    expect(lateInterest(fee("2026-10-01", 348_000), asOf, terms())).toBe(16_600);
    expect(lateInterest(fee("2026-11-01", 348_000), asOf, terms())).toBe(10_002);
    expect(lateInterest(fee("2026-12-01", 348_000), asOf, terms())).toBe(3_618);
  });

  it("un abono a capital dentro de la gracia no causa mora; el resto sí", () => {
    const withPayment = { ...DIC, capitalPayments: [{ date: "2026-12-04", amount: 200_000 }] };
    expect(lateInterest(withPayment, "2026-12-31", terms())).toBe(5_504);
  });

  it("un abono después de la gracia causa mora hasta el día en que se pagó", () => {
    const withPayment = { ...DIC, capitalPayments: [{ date: "2026-12-15", amount: 200_000 }] };
    expect(lateInterest(withPayment, "2026-12-31", terms())).toBe(7_216);
  });

  it("solo sobre capital: lo debido de mora no causa más mora", () => {
    // Igual con o sin mora pendiente: la mora solo depende del capital y las fechas.
    // 2/12 a 31/1: 61 días × 500.000 × diaria = 18.651,94 → 18.652.
    expect(lateInterest(DIC, "2027-01-31", terms())).toBe(18_652);
  });

  it("interés simple: crece en línea recta con los días, nunca sobre sí mismo", () => {
    // Misma tasa todo el periodo: 60 días rinden exactamente el doble que 30.
    const t = terms({ ibcByMonth: ibc({ "2026-12": "17.5", "2027-01": "17.5" }) });
    const thirty = lateInterest(fee("2026-12-01", 1_000_000), "2026-12-31", t);
    const sixty = lateInterest(fee("2026-12-01", 1_000_000), "2027-01-30", t);
    expect(thirty).toBe(18_346);
    expect(sixty).toBe(36_692);
  });

  it("cuota pagada toda a capital: no causa mora después del pago", () => {
    const paid = { ...DIC, capitalPayments: [{ date: "2026-12-10", amount: 500_000 }] };
    expect(lateInterest(paid, "2027-03-31", terms())).toBe(lateInterest(DIC, "2026-12-10", terms()));
  });

  it("abonos mayores que el capital no generan mora negativa", () => {
    const over = { ...DIC, capitalPayments: [{ date: "2026-12-03", amount: 900_000 }] };
    expect(lateInterest(over, "2026-12-31", terms())).toBe(0);
  });
});

describe("lateInterest: sin mora y errores", () => {
  it("las extraordinarias no generan mora, aunque estén vencidas", () => {
    expect(lateInterest({ ...DIC, kind: "extraordinary" }, "2027-06-30", terms())).toBe(0);
  });

  it("las multas no generan mora, aunque estén vencidas y falten la tasa y el IBC", () => {
    const fine = { ...DIC, kind: "fine" as const };
    expect(lateInterest(fine, "2027-06-30", terms())).toBe(0);
    expect(lateInterest(fine, "2027-06-30", terms({ annualRatePct: null, ibcByMonth: ibc({}) }))).toBe(0);
  });

  it("si falta el IBC de un mes, error claro con el mes: nunca supone", () => {
    const t = terms({ ibcByMonth: ibc({ "2026-11": "17.5" }) });
    expect(() => lateInterest(fee("2026-11-01", 348_000), "2026-12-10", t)).toThrow(MissingIbcError);
    expect(() => lateInterest(fee("2026-11-01", 348_000), "2026-12-10", t)).toThrow("2026-12");
    // Dentro de la gracia no hace falta.
    expect(lateInterest(DIC, "2026-12-05", t)).toBe(0);
  });

  it.each(["", "abc", "-1", "101", "25,5", "1e2"])("rechaza la tasa del proyecto %j", (annualRatePct) => {
    expect(() => lateInterest(DIC, "2026-12-31", terms({ annualRatePct }))).toThrow(LateInterestConfigError);
  });

  it("sin tasa del proyecto registrada: error solo si hay mora que liquidar", () => {
    const t = terms({ annualRatePct: null });
    expect(lateInterest(DIC, "2026-12-05", t)).toBe(0);
    expect(lateInterest({ ...DIC, kind: "extraordinary" }, "2027-06-30", t)).toBe(0);
    expect(() => lateInterest(DIC, "2026-12-06", t)).toThrow("La tasa de mora del proyecto no está registrada.");
  });

  it("rechaza un IBC en cero o inválido", () => {
    const t = terms({ ibcByMonth: ibc({ "2026-12": "0" }) });
    expect(() => lateInterest(DIC, "2026-12-31", t)).toThrow(LateInterestConfigError);
  });

  it.each([
    [0, 5],
    [6, 5],
    [1, 29],
    [1.5, 5],
  ])("rechaza vencimiento %s y gracia %s", (dueDay, graceDay) => {
    expect(() => lateInterest(DIC, "2026-12-31", terms({ dueDay, graceDay }))).toThrow(LateInterestConfigError);
  });

  it("rechaza fechas que no existen o capital no entero", () => {
    expect(() => lateInterest(DIC, "2026-02-30", terms())).toThrow(RangeError);
    expect(() => lateInterest(fee("2026-12-15", 1), "2026-12-31", terms())).toThrow(RangeError);
    expect(() => lateInterest(fee("2026-12-01", 1000.5), "2026-12-31", terms())).toThrow(RangeError);
    const future = { ...DIC, capitalPayments: [{ date: "2027-01-02", amount: 1 }] };
    expect(() => lateInterest(future, "2026-12-31", terms())).toThrow(RangeError);
  });
});

describe("lateInterest: correcciones hacia adelante", () => {
  const C = fee("2026-12-01", 100_000);
  const AS_OF = "2026-12-31";

  it("sin correcciones: 30 días (2..31) al 25 %", () => {
    expect(lateInterest(C, AS_OF, terms())).toBe(1_835);
  });

  it("IBC corregido a 12 % desde el 19: los días 2..18 no cambian; 19..31 van al tope 18 %", () => {
    const corrected = terms({ ibcCorrections: new Map([["2026-12", [{ from: "2026-12-19", ratePct: "12" }]]]) });
    expect(lateInterest(C, AS_OF, corrected)).toBe(1_629);
    // Antes de la vigencia, nada cambia.
    expect(lateInterest(C, "2026-12-18", corrected)).toBe(lateInterest(C, "2026-12-18", terms()));
  });

  it("tasa del proyecto corregida a 20 % desde el 19", () => {
    expect(lateInterest(C, AS_OF, terms({ rateCorrections: [{ from: "2026-12-19", ratePct: "20" }] }))).toBe(1_689);
  });

  it("IBC y tasa corregidos en fechas distintas parten el mes en tres tramos", () => {
    const both = terms({
      ibcCorrections: new Map([["2026-12", [{ from: "2026-12-19", ratePct: "12" }]]]),
      rateCorrections: [{ from: "2026-12-25", ratePct: "15" }],
    });
    expect(lateInterest(C, AS_OF, both)).toBe(1_580);
  });

  it("a igual vigencia manda la última corrección de la lista", () => {
    const twice = terms({
      ibcCorrections: new Map([
        ["2026-12", [{ from: "2026-12-19", ratePct: "30" }, { from: "2026-12-19", ratePct: "12" }]],
      ]),
    });
    expect(lateInterest(C, AS_OF, twice)).toBe(1_629);
  });

  it("anota los meses de IBC y la tasa que intervinieron (y nada si no hubo mora)", () => {
    const usage = newRateUsage();
    lateInterest(fee("2026-11-01", 100_000), "2026-12-10", terms({ usage }));
    expect([...usage.ibcMonths]).toEqual(["2026-11", "2026-12"]);
    expect(usage.lateRate).toBe(true);

    const none = newRateUsage();
    lateInterest(C, "2026-12-05", terms({ usage: none }));
    expect(none).toEqual({ ibcMonths: new Set(), lateRate: false, feeDays: true });
  });
});

describe("días de vencimiento y gracia corregidos hacia adelante", () => {
  const corrected = terms({ feeDayCorrections: [{ from: "2027-01-01", dueDay: 1, graceDay: 10 }] });

  it("las cuotas anteriores a la vigencia conservan sus días; las siguientes usan los nuevos", () => {
    expect(feeDaysFor("2026-12-01", corrected)).toEqual({ dueDay: 1, graceDay: 5 });
    expect(feeDaysFor("2027-01-01", corrected)).toEqual({ dueDay: 1, graceDay: 10 });
    expect(feeDates("2027-02-01", corrected)).toEqual({ dueDate: "2027-02-01", graceUntil: "2027-02-10" });
  });

  it("dentro de la nueva gracia no hay mora; pasada, corre desde el día siguiente al vencimiento", () => {
    const jan = fee("2027-01-01", 100_000);
    expect(lateInterest(jan, "2027-01-08", terms())).toBeGreaterThan(0);
    expect(lateInterest(jan, "2027-01-08", corrected)).toBe(0);
    expect(lateInterest(jan, "2027-01-11", corrected)).toBe(lateInterest(jan, "2027-01-11", terms()));
    // Diciembre no cambia.
    expect(lateInterest(fee("2026-12-01", 100_000), "2026-12-31", corrected)).toBe(1_835);
  });

  it("anota que se usaron los días del proyecto", () => {
    const usage = newRateUsage();
    feeDates("2026-12-01", terms({ usage }));
    expect(usage.feeDays).toBe(true);
  });
});

describe("lateInterest: cuota del mes creada al asignar el lote", () => {
  const assigned = (day: string) => fee("2026-12-01", 500_000, { assignedOn: day });

  it("alta después de la gracia (día 20): sin mora ese día; luego corre desde el día siguiente", () => {
    expect(lateInterest(assigned("2026-12-20"), "2026-12-20", terms())).toBe(0);
    // Del 21 al 31: 11 días (no desde el día 2).
    expect(lateInterest(assigned("2026-12-20"), "2026-12-31", terms())).toBe(3_363);
  });

  it("alta dentro de la gracia (día 3): gracia hasta el 5 y mora desde el día 4", () => {
    expect(lateInterest(assigned("2026-12-03"), "2026-12-05", terms())).toBe(0);
    // Del 4 al 6: 3 días.
    expect(lateInterest(assigned("2026-12-03"), "2026-12-06", terms())).toBe(917);
  });

  it("alta el día 1: igual que una cuota normal", () => {
    expect(lateInterest(assigned("2026-12-01"), "2026-12-06", terms())).toBe(1_529);
    expect(lateInterest(assigned("2026-12-01"), "2026-12-31", terms())).toBe(9_173);
  });

  it("un abono el mismo día del alta no causa mora", () => {
    const paid = fee("2026-12-01", 500_000, {
      assignedOn: "2026-12-20",
      capitalPayments: [{ date: "2026-12-20", amount: 500_000 }],
    });
    expect(lateInterest(paid, "2026-12-31", terms())).toBe(0);
  });
});
