import type { PGlite } from "@electric-sql/pglite";
import Decimal from "decimal.js";
import { beforeEach, describe, expect, it } from "vitest";

import { manualAdjustmentSchema } from "@/lib/validation/adjustments";
import { ADMIN, DIC, L1, L2, NOV, NOW, OCT, P1, P2, residentSession, seedPaymentsFixture, TODAY } from "@/test/payments-fixture";
import { createTestDb } from "@/test/pglite";
import { EVENTS_SECRET, signedWompiEvent, wompiTransaction } from "@/test/wompi-webhook";

import { getFeeDetail, previewManualAdjustment, recordManualAdjustment } from "./adjustments";
import { listFeeGroupItems, listFeeGroups } from "./fees";
import { feeFiltersSchema } from "@/lib/validation/fees";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { listPaymentAlerts } from "./payments/alerts";
import { createPaymentIntent } from "./payments/intents";
import { lotStatement } from "./payments/balance";
import { computeLotBalance, getResidentBalance, loadInterestTerms, toResidentBalance, loadLotCredits, loadLotLedger } from "./payments/lot-fees";
import { handleWompiWebhook } from "./payments/webhook";
import { ForbiddenError } from "./session";

let pg: PGlite;
let db: Db;

/** Cuota de septiembre de L2 ($1.000) y de P2 (lote L3), del fixture. */
const SEP_L2 = "40000000-0000-4000-8000-000000000020";
const SEP_P2 = "40000000-0000-4000-8000-000000000030";

const staff = (role: ProjectSession["role"] = "admin", over: Partial<ProjectSession> = {}): ProjectSession => ({
  authUserId: ADMIN,
  userName: "Ana",
  role,
  projectId: P1,
  projectName: "Proyecto A",
  ...over,
});
const adjustment = (feeId: string, amount: string, over: Record<string, string> = {}) =>
  manualAdjustmentSchema.parse({ feeId, lotId: L1, amount, reason: "Corrección del acta 12", ...over });
const adjust = (feeId: string, amount: string, over: Record<string, string> = {}, session = staff()) =>
  recordManualAdjustment(db, session, adjustment(feeId, amount, over), NOW);
const balance = async () =>
  (await computeLotBalance(db, { projectId: P1, lotId: L1 }, TODAY)).fees.map((f) => [f.feeId, f.capital, f.interest]);
const rows = async <T = Record<string, unknown>>(sql: string) => (await pg.query<T>(sql)).rows;

/** Laura abona $400.000 el 18/12: mora de las tres (30.220), octubre completo y 21.780 de noviembre. */
async function pay400k() {
  await createPaymentIntent(db, residentSession(), { mode: "partial", amount: 400_000 }, { today: TODAY, now: NOW, newReference: () => "KP-1" });
  const tx = wompiTransaction({ id: "tx-1", reference: "KP-1", amountInCents: 40_000_000 });
  const status = await handleWompiWebhook(db, signedWompiEvent({ ...tx, status: "APPROVED" }, { timestamp: Math.floor(NOW.getTime() / 1000) }), null, {
    eventsSecret: EVENTS_SECRET,
    environment: "sandbox",
    getTransaction: async () => tx,
  });
  expect(status).toBe(200);
}

beforeEach(async () => {
  const test = await createTestDb();
  pg = test.pg;
  db = test.db;
  await seedPaymentsFixture(pg);
});

describe("el saldo y la mora cambian desde el origen de la cuota", () => {
  it("negativo: diciembre baja a $300.000 y su mora se recalcula desde el día 2", async () => {
    expect(await balance()).toEqual([
      [OCT, 348_000, 16_600],
      [NOV, 348_000, 10_002],
      [DIC, 348_000, 3_618],
    ]);
    expect(await adjust(DIC, "-48.000")).toMatchObject({ capitalBefore: 348_000, capitalAfter: 300_000 });
    // 300.000 × 17 días al 25 % EA, interés simple = 3.119 (calculado aparte).
    expect(await balance()).toEqual([
      [OCT, 348_000, 16_600],
      [NOV, 348_000, 10_002],
      [DIC, 300_000, 3_119],
    ]);
  });

  it("positivo: octubre sube a $400.000 y causa mora sobre ese valor desde el 2 de octubre", async () => {
    await adjust(OCT, "52000");
    // 400.000 × 78 días = 19.080.
    expect((await balance())[0]).toEqual([OCT, 400_000, 19_080]);
  });

  it("una corrección es otro ajuste: el historial los conserva y el saldo vuelve al original", async () => {
    await adjust(DIC, "-48.000");
    await adjust(DIC, "+48.000", { reason: "Se revierte el ajuste anterior" });
    expect(await balance()).toContainEqual([DIC, 348_000, 3_618]);

    const detail = await getFeeDetail(db, staff(), DIC, TODAY);
    expect(detail).toMatchObject({ originalAmount: 348_000, capital: 348_000, owed: { capital: 348_000, interest: 3_618 } });
    expect(detail?.adjustments.map((a) => [a.amount, a.capitalAfter, a.reason])).toEqual([
      [-48_000, 300_000, "Corrección del acta 12"],
      [48_000, 348_000, "Se revierte el ajuste anterior"],
    ]);
  });

  it("el listado de cuotas muestra el valor con ajustes y el generado", async () => {
    await adjust(DIC, "-48.000");
    const group = { period: "2026-12-01", kind: "ordinary", amount: 348_000 } as const;
    expect(await listFeeGroupItems(db, staff(), group)).toMatchObject([{ id: DIC, amount: 348_000, adjustedAmount: 300_000 }]);
    const { rows: groups } = await listFeeGroups(db, staff(), feeFiltersSchema.parse({ period: "2026-12" }));
    expect(groups).toMatchObject([{ ...group, lots: 1, totalAmount: 300_000 }]);
  });

  it("deja el ajuste inmutable y el antes y el después del capital en audit_log", async () => {
    const { id } = await adjust(DIC, "-48.000");
    expect(await rows(`select kind, amount::int, fee_id, lot_id, reason, created_by from adjustments`)).toEqual([
      { kind: "manual", amount: -48_000, fee_id: DIC, lot_id: L1, reason: "Corrección del acta 12", created_by: ADMIN },
    ]);
    expect(await rows(`select action, entity_type, entity_id, actor_user_id, project_id, before, after from audit_log`)).toEqual([
      {
        action: "adjustment.created",
        entity_type: "adjustment",
        entity_id: id,
        actor_user_id: ADMIN,
        project_id: P1,
        // Capital y mora causada de la cuota a la fecha, antes y después.
        before: { feeId: DIC, lotId: L1, capital: 348_000, interest: 3_618 },
        after: {
          feeId: DIC,
          lotId: L1,
          capital: 300_000,
          interest: 3_119,
          amount: -48_000,
          reason: "Corrección del acta 12",
          paidCapital: 0,
          paidInterest: 0,
        },
      },
    ]);
    await expect(pg.exec(`update adjustments set amount = 1`)).rejects.toThrow();
    await expect(pg.exec(`delete from adjustments`)).rejects.toThrow();
  });
});

describe("límites con lo ya pagado", () => {
  it("ya no rechaza el capital por debajo de lo pagado: el capital pagado de más queda a favor", async () => {
    await pay400k();
    // Octubre ya pagó 348.000 de capital: bajarla 1 deja $1 de capital pagado de más.
    expect(await adjust(OCT, "-1")).toMatchObject({ capitalAfter: 347_999, credit: 1, creditCapital: 1, creditInterest: 0 });
  });

  it("rechaza el que deja el capital de la cuota por debajo de 0: lo máximo es todo su capital", async () => {
    await pay400k();
    await expect(adjust(OCT, "-348.001")).rejects.toThrow(
      "El capital de la cuota no puede quedar por debajo de $0. Lo máximo que se puede disminuir es $348.000.",
    );
    expect(await rows(`select count(*)::int as n from adjustments where kind = 'manual'`)).toEqual([{ n: 0 }]);
    expect(await rows(`select count(*)::int as n from lot_credits where adjustment_id is not null`)).toEqual([{ n: 0 }]);
    expect(await rows(`select count(*)::int as n from audit_log where action = 'adjustment.created'`)).toEqual([{ n: 0 }]);
  });

  it("si la mora ya pagada queda por encima de la recalculada, el sobrante pasa a saldo a favor", async () => {
    await pay400k();
    // Noviembre pagó 10.002 de mora; con capital 21.780 desde el origen la mora sería 626.
    await adjust(NOV, "-326.220");
    expect(await rows(`select amount::int from lot_credits where adjustment_id is not null`)).toEqual([{ amount: 9_376 }]);
  });

  it("también con un ajuste pequeño: lo que sobra de mora, por poco que sea, queda a favor", async () => {
    await pay400k();
    // Diciembre pagó su mora (3.618) y nada de capital: bajarla 1.000 deja la mora causada en 3.607.
    expect(await adjust(DIC, "-1.000")).toMatchObject({ capitalAfter: 347_000, credit: 11 });
    // Subir siempre se puede: más capital, más mora, sin saldo a favor.
    expect(await adjust(DIC, "10.000")).toMatchObject({ capitalAfter: 357_000, credit: 0 });
  });

  it("si falta el IBC para recalcular, el negativo se rechaza con un mensaje claro; el positivo no lo necesita", async () => {
    const l2 = { lotId: L2 };
    await expect(adjust(SEP_L2, "-500", l2)).rejects.toThrow("Falta un parámetro de mora");
    expect(await adjust(SEP_L2, "500", l2)).toMatchObject({ capitalAfter: 1_500 });
  });
});

describe("validación", () => {
  it("acepta signo y puntos de miles", () => {
    expect(adjustment(DIC, "-48.000").amount).toBe(-48_000);
    expect(adjustment(DIC, "+5.000").amount).toBe(5_000);
    expect(adjustment(DIC, "12000").amount).toBe(12_000);
    expect(adjustment(DIC, "1", { reason: "x".repeat(300) }).reason).toHaveLength(300);
  });

  it.each([
    ["amount", "0"],
    ["amount", "-0"],
    ["amount", "1,5"],
    ["amount", "10.5"],
    ["amount", "abc"],
    ["amount", ""],
    ["amount", "99999999999999999"],
    ["reason", "   "],
    ["reason", "x".repeat(301)],
    ["feeId", "no-es-uuid"],
  ])("rechaza %s = %j", (field, value) => {
    const result = manualAdjustmentSchema.safeParse({
      feeId: DIC,
      lotId: L1,
      amount: "-1.000",
      reason: "Motivo",
      [field]: value,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual([field]);
  });

  it("la base rechaza un ajuste en cero aunque se salte la validación", async () => {
    await expect(
      pg.exec(`insert into adjustments (project_id, lot_id, fee_id, amount, reason, created_by)
        values ('${P1}', '${L1}', '${DIC}', 0, 'x', '${ADMIN}')`),
    ).rejects.toThrow();
  });
});

describe("permisos y aislamiento", () => {
  it.each(["consejo", "contador"] as const)("%s no puede registrar ajustes, pero ve el detalle", async (role) => {
    await expect(adjust(DIC, "-1.000", {}, staff(role))).rejects.toThrow(ForbiddenError);
    expect(await getFeeDetail(db, staff(role), DIC, TODAY)).toMatchObject({ id: DIC, adjustments: [] });
    expect(await rows(`select count(*)::int as n from adjustments`)).toEqual([{ n: 0 }]);
  });

  it("superadmin sí puede", async () => {
    expect(await adjust(DIC, "-1.000", {}, staff("superadmin"))).toMatchObject({ capitalAfter: 347_000 });
  });


  it("la cuota debe ser del lote y del proyecto de la sesión", async () => {
    // Cuota de L1 con el lote L2.
    await expect(adjust(DIC, "-1.000", { lotId: L2 })).rejects.toThrow("La cuota no existe en este proyecto.");
    // Cuota de otro proyecto, con su lote.
    await expect(adjust(SEP_P2, "-1", { lotId: "20000000-0000-4000-8000-000000000003" })).rejects.toThrow(
      "La cuota no existe en este proyecto.",
    );
    expect(await getFeeDetail(db, staff(), SEP_P2, TODAY)).toBeNull();
    expect(await getFeeDetail(db, staff("admin", { projectId: P2 }), DIC, TODAY)).toBeNull();
    expect(await rows(`select count(*)::int as n from adjustments`)).toEqual([{ n: 0 }]);
  });
});

// --- Lote L4: septiembre de $500.000 pagada el 1/10 (30 días tarde) y octubre de $500.000 sin pagar. ---
const L4 = "20000000-0000-4000-8000-000000000004";
const SEP4 = "40000000-0000-4000-8000-000000000040";
const OCT4 = "40000000-0000-4000-8000-000000000041";
/** 10 a. m. del 1/10/2026 (pago) y del 15/10/2026 (ajuste) en Bogotá. */
const PAY_AT = new Date("2026-10-01T15:00:00.000Z");
const ADJUST_AT = new Date("2026-10-15T15:00:00.000Z");
const scopeL4 = { projectId: P1, lotId: L4 };

/** Interés simple al 25 % EA por `days` días, redondeado una vez (cálculo aparte, como oráculo). */
const simple = (capital: number, days: number) =>
  new Decimal(1.25).pow(new Decimal(1).div(365)).minus(1).times(capital).times(days).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
/** Varios tramos de capital con sus días, redondeado una vez al final. */
const simpleMix = (...parts: [number, number][]) =>
  parts
    .reduce((t, [capital, days]) => t.plus(new Decimal(capital).times(days)), new Decimal(0))
    .times(new Decimal(1.25).pow(new Decimal(1).div(365)).minus(1))
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toNumber();
/** Mora de septiembre al pagarla el 1/10, sobre $500.000. */
const PAID_INTEREST = simple(500_000, 30);

const lauraL4 = () => residentSession({ lotId: L4, lotLabel: "Manzana 4 · Lote 14" });
const adjustL4 = (feeId: string, amount: string, session = staff(), reason = "Acta 13: la cuota era menor") =>
  recordManualAdjustment(db, session, manualAdjustmentSchema.parse({ feeId, lotId: L4, amount, reason }), ADJUST_AT);

async function seedL4() {
  await pg.exec(`
    insert into ibc_rates (month, rate_pct, recorded_by) values ('2026-09-01', 17.5, '${ADMIN}');
    insert into lots (id, project_id, block_number, lot_number, area_m2, location) values ('${L4}', '${P1}', '4', '14', 100, 'middle');
    insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P1}', '${L4}', '30000000-0000-4000-8000-000000000001', 'owner');
    insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by, created_at) values
      ('${SEP4}', '${P1}', '${L4}', '2026-09-01', 'ordinary', 500000, 'Acta 12', '${ADMIN}', '2026-09-01T12:00:00Z'),
      ('${OCT4}', '${P1}', '${L4}', '2026-10-01', 'ordinary', 500000, 'Acta 12', '${ADMIN}', '2026-10-01T12:00:00Z');
  `);
}

/** Laura paga el 1/10 la mora de septiembre y `capital` de su capital. */
async function payL4(capital: number) {
  const amount = PAID_INTEREST + capital;
  await createPaymentIntent(db, lauraL4(), { mode: "partial", amount }, { today: "2026-10-01", now: PAY_AT, newReference: () => "KP-9" });
  const tx = wompiTransaction({ id: "tx-9", reference: "KP-9", amountInCents: amount * 100, createdAt: PAY_AT, finalizedAt: PAY_AT });
  const status = await handleWompiWebhook(db, signedWompiEvent({ ...tx, status: "APPROVED" }, { timestamp: Math.floor(PAY_AT.getTime() / 1000) }), null, {
    eventsSecret: EVENTS_SECRET,
    environment: "sandbox",
    getTransaction: async () => tx,
  });
  expect(status).toBe(200);
  expect(await rows(`select fee_id, interest::int, capital::int from payment_allocations where lot_id = '${L4}' and (interest > 0 or capital > 0)`)).toEqual([
    { fee_id: SEP4, interest: PAID_INTEREST, capital },
  ]);
}

describe("mora pagada de más: saldo a favor por ajuste", () => {
  // Pagó la mora y $400.000 de capital; luego se baja a $400.000: solo sobra mora.
  const SURPLUS = PAID_INTEREST - simple(400_000, 30);
  const scope = scopeL4;
  const adjustSep = (session = staff()) => adjustL4(SEP4, "-100.000", session, "Acta 13: la cuota era de $400.000");

  beforeEach(async () => {
    await seedL4();
    await payL4(400_000);
  });

  it("el ajuste se acepta y deja a favor la mora pagada menos la recalculada sobre $400.000", async () => {
    expect(SURPLUS).toBeGreaterThan(0);
    const result = await adjustSep();
    expect(result).toMatchObject({ capitalBefore: 500_000, capitalAfter: 400_000, credit: SURPLUS });

    const [adj] = await rows<{ id: string }>(`select id from adjustments where fee_id = '${SEP4}'`);
    expect(await rows(`select project_id, lot_id, payment_id, adjustment_id, amount::int, credited_at from lot_credits`)).toEqual([
      { project_id: P1, lot_id: L4, payment_id: null, adjustment_id: adj?.id, amount: SURPLUS, credited_at: ADJUST_AT },
    ]);
    expect(await rows(`select kind, lot_id, adjustment_id, amount::int, reviewed_at from payment_alerts where adjustment_id is not null`)).toEqual([
      { kind: "credit", lot_id: L4, adjustment_id: adj?.id, amount: SURPLUS, reviewed_at: null },
    ]);
    // La administración la ve con el motivo del ajuste; otro proyecto no la ve.
    expect((await listPaymentAlerts(db, staff())).filter((a) => a.adjustmentReason !== null)).toMatchObject([
      { kind: "credit", lotLabel: "Manzana 4 · Lote 14", amount: SURPLUS, adjustmentReason: "Acta 13: la cuota era de $400.000", transactionId: null },
    ]);
    expect(await listPaymentAlerts(db, staff("admin", { projectId: P2 }))).toEqual([]);
  });

  it("deja en audit_log el ajuste y el saldo a favor, con la mora pagada, la recalculada y el sobrante", async () => {
    const { id } = await adjustSep();
    const [credit] = await rows<{ id: string }>(`select id from lot_credits where adjustment_id = '${id}'`);
    expect(
      await rows(`select action, entity_type, entity_id, actor_user_id, after from audit_log where action in ('adjustment.created', 'lot_credit.created') and entity_id in ('${id}', '${credit?.id}') order by action`),
    ).toEqual([
      expect.objectContaining({ action: "adjustment.created", entity_id: id, actor_user_id: ADMIN }),
      {
        action: "lot_credit.created",
        entity_type: "lot_credit",
        entity_id: credit?.id,
        actor_user_id: ADMIN,
        after: {
          lotId: L4,
          feeId: SEP4,
          adjustmentId: id,
          capitalBefore: 500_000,
          capitalAfter: 400_000,
          paidCapital: 400_000,
          paidInterest: PAID_INTEREST,
          // Antes: 400.000 hasta el 1/10 (30 días) y los 100.000 sin pagar hasta el 15/10 (44 días), un redondeo.
          interestBefore: simpleMix([400_000, 30], [100_000, 44]),
          interestAfter: PAID_INTEREST - SURPLUS,
          capitalSurplus: 0,
          interestSurplus: SURPLUS,
          amount: SURPLUS,
          creditedAt: ADJUST_AT.toISOString(),
        },
      },
    ]);
  });

  it("la cuota queda con mora 0, overpaidInterest vacío y el saldo a favor va solo a la siguiente cuota", async () => {
    await adjustSep();
    const [ledger, credits, terms] = await Promise.all([loadLotLedger(db, scope), loadLotCredits(db, scope), loadInterestTerms(db, P1)]);
    expect(credits).toEqual([{ date: "2026-10-15", amount: SURPLUS, refund: { feeId: SEP4, capital: 0, interest: SURPLUS } }]);
    expect(lotStatement(ledger, "2026-10-15", terms, credits).overpaidInterest).toEqual([]);

    const balance = await computeLotBalance(db, scope, "2026-10-15");
    expect(balance.credit).toBe(0);
    // Septiembre no aparece; octubre recibe el saldo en su mora (14 días sobre 500.000).
    expect(balance.fees.map((f) => [f.feeId, f.capital, f.interest, f.creditApplied])).toEqual([
      [OCT4, 500_000, simple(500_000, 14) - SURPLUS, SURPLUS],
    ]);
    // El residente ve lo mismo.
    expect(toResidentBalance(balance)).toEqual(await getResidentBalance(db, lauraL4(), "2026-10-15"));

    const detail = await getFeeDetail(db, staff(), SEP4, "2026-10-15");
    expect(detail).toMatchObject({ capital: 400_000, paidInterest: PAID_INTEREST, owed: { capital: 0, interest: 0 } });
    expect(detail?.adjustments).toMatchObject([{ amount: -100_000, capitalAfter: 400_000, credit: SURPLUS }]);
  });

  it("un ajuste que no deja mora pagada de más no crea saldo a favor", async () => {
    // Octubre no tiene pagos: bajarla solo baja su mora.
    const result = await recordManualAdjustment(
      db,
      staff(),
      manualAdjustmentSchema.parse({ feeId: OCT4, lotId: L4, amount: "-50.000", reason: "Corrección" }),
      ADJUST_AT,
    );
    expect(result).toMatchObject({ credit: 0, creditCapital: 0, creditInterest: 0 });
    expect(await rows(`select count(*)::int as n from lot_credits where adjustment_id is not null`)).toEqual([{ n: 0 }]);
    expect(await rows(`select count(*)::int as n from payment_alerts where adjustment_id is not null`)).toEqual([{ n: 0 }]);
    expect(await rows(`select count(*)::int as n from audit_log where action = 'lot_credit.created'`)).toEqual([{ n: 0 }]);
  });

  it.each(["consejo", "contador"] as const)("%s no puede, y no se crea saldo a favor", async (role) => {
    await expect(adjustSep(staff(role))).rejects.toThrow(ForbiddenError);
    expect(await rows(`select count(*)::int as n from lot_credits where adjustment_id is not null`)).toEqual([{ n: 0 }]);
  });

  it("superadmin sí puede", async () => {
    expect(await adjustSep(staff("superadmin"))).toMatchObject({ credit: SURPLUS });
  });

  it("aislamiento: otro proyecto no ajusta la cuota ni ve su saldo a favor", async () => {
    await expect(adjustSep(staff("admin", { projectId: P2 }))).rejects.toThrow("La cuota no existe en este proyecto.");
    await adjustSep();
    expect(await loadLotCredits(db, { projectId: P2, lotId: L4 })).toEqual([]);
    expect(await getFeeDetail(db, staff("admin", { projectId: P2 }), SEP4, "2026-10-15")).toBeNull();
  });
});

describe("capital pagado de más: también pasa a saldo a favor", () => {
  beforeEach(seedL4);

  const lotCredit = async () =>
    rows(`select amount::int, refunded_capital::int, refunded_interest::int from lot_credits where adjustment_id is not null`);

  it("cuota pagada completa y ajuste de −$100.000: un solo saldo a favor por $100.000 más la mora de más", async () => {
    await payL4(500_000);
    const interestSurplus = PAID_INTEREST - simple(400_000, 30);
    const result = await adjustL4(SEP4, "-100.000");
    expect(result).toMatchObject({
      capitalBefore: 500_000,
      capitalAfter: 400_000,
      creditCapital: 100_000,
      creditInterest: interestSurplus,
      credit: 100_000 + interestSurplus,
    });
    expect(await lotCredit()).toEqual([
      { amount: 100_000 + interestSurplus, refunded_capital: 100_000, refunded_interest: interestSurplus },
    ]);
    expect(await rows(`select kind, amount::int from payment_alerts where adjustment_id is not null`)).toEqual([
      { kind: "credit", amount: 100_000 + interestSurplus },
    ]);
    // Las asignaciones del pago no se tocan.
    expect(await rows(`select capital::int, interest::int from payment_allocations where fee_id = '${SEP4}'`)).toEqual([
      { capital: 500_000, interest: PAID_INTEREST },
    ]);
  });

  it("pago parcial de $200.000 y ajuste de −$400.000 (capital nuevo $100.000): $100.000 más la mora de más", async () => {
    await payL4(200_000);
    const interestSurplus = PAID_INTEREST - simple(100_000, 30);
    expect(await adjustL4(SEP4, "-400.000")).toMatchObject({
      capitalAfter: 100_000,
      creditCapital: 100_000,
      creditInterest: interestSurplus,
      credit: 100_000 + interestSurplus,
    });
    expect(await lotCredit()).toEqual([
      { amount: 100_000 + interestSurplus, refunded_capital: 100_000, refunded_interest: interestSurplus },
    ]);
  });

  it("si el capital queda igual o por encima de lo pagado, no hay saldo a favor de capital", async () => {
    await payL4(200_000);
    // Capital nuevo 200.000 = pagado: solo sobra mora.
    expect(await adjustL4(SEP4, "-300.000")).toMatchObject({ capitalAfter: 200_000, creditCapital: 0 });
    // Octubre no tiene pagos: ni capital ni mora de más.
    expect(await adjustL4(OCT4, "-100.000")).toMatchObject({ credit: 0, creditCapital: 0, creditInterest: 0 });
    expect(await rows(`select refunded_capital::int from lot_credits where adjustment_id is not null`)).toEqual([{ refunded_capital: 0 }]);
  });

  it("rechaza dejar el capital por debajo de 0; todo el capital sí se puede rebajar", async () => {
    await payL4(500_000);
    await expect(adjustL4(SEP4, "-500.001")).rejects.toThrow(
      "El capital de la cuota no puede quedar por debajo de $0. Lo máximo que se puede disminuir es $500.000.",
    );
    expect(await lotCredit()).toEqual([]);
    // Rebajarla toda devuelve todo lo pagado: capital y mora.
    expect(await adjustL4(SEP4, "-500.000")).toMatchObject({
      capitalAfter: 0,
      creditCapital: 500_000,
      creditInterest: PAID_INTEREST,
      credit: 500_000 + PAID_INTEREST,
    });
  });

  it("después, la cuota no muestra pendientes negativos y el saldo va a la próxima cuota con la imputación global", async () => {
    await payL4(500_000);
    const { credit } = await adjustL4(SEP4, "-100.000");
    const [ledger, credits, terms] = await Promise.all([loadLotLedger(db, scopeL4), loadLotCredits(db, scopeL4), loadInterestTerms(db, P1)]);
    const statement = lotStatement(ledger, "2026-10-15", terms, credits);
    expect(statement.overpaidCapital).toEqual([]);
    expect(statement.overpaidInterest).toEqual([]);

    const balance = await computeLotBalance(db, scopeL4, "2026-10-15");
    expect(balance.credit).toBe(0);
    // Octubre: primero su mora (14 días sobre 500.000), luego el capital.
    const octInterest = simple(500_000, 14);
    expect(balance.fees.map((f) => [f.feeId, f.capital, f.interest, f.creditApplied])).toEqual([
      [OCT4, 500_000 - (credit - octInterest), 0, credit],
    ]);
    expect(toResidentBalance(balance)).toEqual(await getResidentBalance(db, lauraL4(), "2026-10-15"));
    expect(await getFeeDetail(db, staff(), SEP4, "2026-10-15")).toMatchObject({
      capital: 400_000,
      owed: { capital: 0, interest: 0 },
      adjustments: [{ amount: -100_000, credit, creditCapital: 100_000 }],
    });
  });

  it("deja en audit_log el capital y la mora antes y después, y el desglose del sobrante", async () => {
    await payL4(500_000);
    const interestSurplus = PAID_INTEREST - simple(400_000, 30);
    const { id } = await adjustL4(SEP4, "-100.000");
    expect(await rows(`select before, after from audit_log where action = 'adjustment.created' and entity_id = '${id}'`)).toEqual([
      {
        before: { feeId: SEP4, lotId: L4, capital: 500_000, interest: PAID_INTEREST },
        after: {
          feeId: SEP4,
          lotId: L4,
          capital: 400_000,
          interest: PAID_INTEREST - interestSurplus,
          amount: -100_000,
          reason: "Acta 13: la cuota era menor",
          paidCapital: 500_000,
          paidInterest: PAID_INTEREST,
        },
      },
    ]);
    expect(await rows(`select after from audit_log where action = 'lot_credit.created'`)).toEqual([
      {
        after: expect.objectContaining({
          adjustmentId: id,
          capitalBefore: 500_000,
          capitalAfter: 400_000,
          paidCapital: 500_000,
          capitalSurplus: 100_000,
          interestSurplus,
          amount: 100_000 + interestSurplus,
        }),
      },
    ]);
  });

  it("vista previa: muestra el saldo a favor que va a generar, sin registrar nada", async () => {
    await payL4(500_000);
    const interestSurplus = PAID_INTEREST - simple(400_000, 30);
    const input = manualAdjustmentSchema.parse({ feeId: SEP4, lotId: L4, amount: "-100.000", reason: "Acta 13" });
    expect(await previewManualAdjustment(db, staff(), input, ADJUST_AT)).toEqual({
      capitalBefore: 500_000,
      capitalAfter: 400_000,
      creditCapital: 100_000,
      creditInterest: interestSurplus,
      credit: 100_000 + interestSurplus,
    });
    expect(await rows(`select count(*)::int as n from adjustments`)).toEqual([{ n: 0 }]);
    // Si al confirmar el saldo a favor ya no es el que se mostró, no se registra.
    await expect(
      recordManualAdjustment(db, staff(), { ...input, expectedCredit: 1 }, ADJUST_AT),
    ).rejects.toThrow("El saldo a favor cambió");
    expect(await rows(`select count(*)::int as n from adjustments`)).toEqual([{ n: 0 }]);
    expect(await recordManualAdjustment(db, staff(), { ...input, expectedCredit: 100_000 + interestSurplus }, ADJUST_AT)).toMatchObject({
      credit: 100_000 + interestSurplus,
    });
  });

  it("permisos y aislamiento: consejo y contador no; otro proyecto tampoco, ni ve el saldo a favor", async () => {
    await payL4(500_000);
    const input = manualAdjustmentSchema.parse({ feeId: SEP4, lotId: L4, amount: "-100.000", reason: "Acta 13" });
    for (const role of ["consejo", "contador"] as const) {
      await expect(adjustL4(SEP4, "-100.000", staff(role))).rejects.toThrow(ForbiddenError);
      await expect(previewManualAdjustment(db, staff(role), input, ADJUST_AT)).rejects.toThrow(ForbiddenError);
    }
    const other = staff("admin", { projectId: P2 });
    await expect(adjustL4(SEP4, "-100.000", other)).rejects.toThrow("La cuota no existe en este proyecto.");
    await expect(previewManualAdjustment(db, other, input, ADJUST_AT)).rejects.toThrow("La cuota no existe en este proyecto.");
    expect(await lotCredit()).toEqual([]);
    await adjustL4(SEP4, "-100.000", staff("superadmin"));
    expect(await loadLotCredits(db, { projectId: P2, lotId: L4 })).toEqual([]);
  });
});

