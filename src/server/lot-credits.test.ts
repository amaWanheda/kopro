import { beforeEach, describe, expect, it } from "vitest";

import { manualAdjustmentSchema } from "@/lib/validation/adjustments";
import { billingSettingsSchema, feeDaysCorrectionSchema, ibcRateSchema, lateRateCorrectionSchema } from "@/lib/validation/billing";
import {
  creditApplicationPreviewSchema,
  creditApplicationSchema,
  creditCancellationSchema,
  creditRefundSchema,
} from "@/lib/validation/lot-credits";
import { ADMIN, DIC, handOverL1ToPedro, L1, L2, L3, NOV, NOW, OCT, P1, P2, pedroSession, residentSession, seedPaymentsFixture, TODAY, TOTAL } from "@/test/payments-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { EVENTS_SECRET, signedWompiEvent, wompiTransaction } from "@/test/wompi-webhook";

import { recordManualAdjustment } from "./adjustments";
import {
  getBillingSettings,
  listIbcMonths,
  recordFeeDaysCorrection,
  recordIbcRate,
  recordLateRateCorrection,
  updateBillingSettings,
} from "./billing-settings";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import {
  applyLotCredit,
  cancelCreditMovement,
  type CreditApplicationPreview,
  listLotCredits,
  previewCreditApplication,
  recordCreditRefund,
} from "./lot-credits";
import { createPaymentIntent } from "./payments/intents";
import { ForbiddenError } from "./session";
import { computeLotBalance, getResidentBalance, toResidentBalance } from "./payments/lot-fees";
import { handleWompiWebhook, reversePayment } from "./payments/webhook";

const shared = sharedTestDb();

let sql: TestSql;
let db: Db;

const ENE = "40000000-0000-4000-8000-000000000013";
/** 10 a. m. del 22/12/2026 en Bogotá: la administración decide días después del saldo a favor. */
const D22 = new Date("2026-12-22T15:00:00.000Z");
const DAY22 = "2026-12-22";
const scope = { projectId: P1, lotId: L1 };

const staff = (role: ProjectSession["role"] = "admin", over: Partial<ProjectSession> = {}): ProjectSession => ({
  authUserId: ADMIN,
  userName: "Ana",
  role,
  projectId: P1,
  projectName: "Proyecto A",
  ...over,
});

const rows = async <T = Record<string, unknown>>(statement: string) => (await sql.query<T>(statement)).rows;

async function approve(reference: string, amount: number) {
  const tx = wompiTransaction({ id: `tx-${reference}`, reference, amountInCents: amount * 100 });
  const status = await handleWompiWebhook(
    db,
    signedWompiEvent({ ...tx, status: "APPROVED" }, { timestamp: Math.floor(NOW.getTime() / 1000) }),
    null,
    { eventsSecret: EVENTS_SECRET, environment: "sandbox", getTransaction: async () => tx },
  );
  expect(status).toBe(200);
}

async function pay(input: { mode: "total" } | { mode: "partial"; amount: number }, reference: string, amount: number) {
  await createPaymentIntent(db, residentSession(), input, { today: TODAY, now: NOW, newReference: () => reference });
  await approve(reference, amount);
}

const creditIds = async () => (await rows<{ id: string }>(`select id from lot_credits order by credited_at, id`)).map((r) => r.id);

/**
 * Abona 400.000 el 18/12 (octubre completa, noviembre en parte) y la administración baja
 * octubre a $0: quedan a favor 348.000 de capital y 16.600 de mora. Noviembre y diciembre se deben.
 */
async function creditFromAdjustment(): Promise<string> {
  await pay({ mode: "partial", amount: 400_000 }, "KP-1", 400_000);
  await recordManualAdjustment(
    db,
    staff(),
    manualAdjustmentSchema.parse({ feeId: OCT, lotId: L1, amount: "-348.000", reason: "Exonerada por el consejo" }),
    NOW,
  );
  const [id] = await creditIds();
  if (!id) throw new Error("debería haber un saldo a favor");
  return id;
}
const CREDIT = 348_000 + 16_600;

/** Lo mismo, pero con todo pagado y enero ya generada (vence el 1/1: aún no se cobra el 22/12). */
async function creditWithEverythingPaid(): Promise<string> {
  await pay({ mode: "total" }, "KP-1", TOTAL);
  await recordManualAdjustment(
    db,
    staff(),
    manualAdjustmentSchema.parse({ feeId: OCT, lotId: L1, amount: "-348.000", reason: "Exonerada por el consejo" }),
    NOW,
  );
  await sql.exec(`insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by, created_at) values
    ('${ENE}', '${P1}', '${L1}', '2027-01-01', 'ordinary', 348000, 'Acta 12', '${ADMIN}', '2026-12-20 12:00:00')`);
  const [id] = await creditIds();
  if (!id) throw new Error("debería haber un saldo a favor");
  return id;
}

const preview = (creditId: string, amount: string, session = staff(), lotId = L1) =>
  previewCreditApplication(db, session, creditApplicationPreviewSchema.parse({ lotId, creditId, amount }), D22);

const apply = (plan: CreditApplicationPreview, amount: string, session = staff()) =>
  applyLotCredit(
    db,
    session,
    creditApplicationSchema.parse({
      lotId: L1,
      creditId: plan.creditId,
      amount,
      expected: plan.lines.map((l) => ({ feeId: l.feeId, interest: l.interest, capital: l.capital })),
    }),
    D22,
  );

const refund = (creditId: string, amount: string, expectedAvailable: number, session = staff(), lotId = L1) =>
  recordCreditRefund(
    db,
    session,
    creditRefundSchema.parse({
      lotId,
      creditId,
      amount,
      refundedOn: DAY22,
      method: "bank_transfer",
      reference: "TRF-001",
      note: "Devuelto a la cuenta del propietario",
      expectedAvailable,
    }),
    D22,
  );

const cancel = (movementId: string, session = staff()) =>
  cancelCreditMovement(db, session, creditCancellationSchema.parse({ lotId: L1, movementId, reason: "Error de digitación" }), D22);

const available = async (creditId: string) => (await listLotCredits(db, scope)).find((c) => c.id === creditId)?.available;

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
});

describe("aplicar un saldo a favor", () => {
  it("todo: primero la mora de todas, luego el capital de la más antigua; cubre noviembre entera y sigue con diciembre", async () => {
    const creditId = await creditFromAdjustment();
    const before = await computeLotBalance(db, scope, DAY22);
    expect(before.credit).toBe(CREDIT);
    const [nov, dic] = before.fees;
    expect(before.fees.map((f) => f.feeId)).toEqual([NOV, DIC]);
    if (!nov || !dic) throw new Error("deberían deberse noviembre y diciembre");
    // La mora corre normal mientras no se decide.
    expect(nov.interest).toBeGreaterThan(0);
    expect(dic.interest).toBeGreaterThan(0);

    const plan = await preview(creditId, "364.600");
    const toDic = CREDIT - nov.interest - dic.interest - nov.capital;
    expect(plan).toEqual({
      creditId,
      available: CREDIT,
      requested: CREDIT,
      applied: CREDIT,
      remaining: 0,
      lines: [
        { feeId: NOV, period: "2026-11-01", kind: "ordinary", dueDate: "2026-11-01", interest: nov.interest, capital: nov.capital, owedBefore: nov.interest + nov.capital, owedAfter: 0 },
        { feeId: DIC, period: "2026-12-01", kind: "ordinary", dueDate: "2026-12-01", interest: dic.interest, capital: toDic, owedBefore: dic.interest + dic.capital, owedAfter: dic.capital - toDic },
      ],
    });
    // La vista previa no registra nada.
    expect(await rows(`select count(*) as n from lot_credit_movements`)).toEqual([{ n: 0 }]);

    const result = await apply(plan, "364.600");
    expect(result.applied).toBe(CREDIT);

    const after = await computeLotBalance(db, scope, DAY22);
    expect(after.credit).toBe(0);
    expect(after.fees.map((f) => [f.feeId, f.capital, f.interest, f.creditApplied])).toEqual([[DIC, dic.capital - toDic, 0, dic.interest + toDic]]);
    // El residente ve la cuota rebajada.
    expect(await getResidentBalance(db, residentSession(), DAY22)).toEqual(toResidentBalance(after));
    expect(await available(creditId)).toBe(0);
  });

  it("parte: el resto sigue disponible", async () => {
    const creditId = await creditFromAdjustment();
    const plan = await preview(creditId, "100.000");
    expect(plan).toMatchObject({ applied: 100_000, remaining: CREDIT - 100_000 });
    await apply(plan, "100.000");
    expect(await available(creditId)).toBe(CREDIT - 100_000);
    expect((await computeLotBalance(db, scope, DAY22)).credit).toBe(CREDIT - 100_000);
  });

  it("primero la mora: un importe pequeño no toca el capital", async () => {
    const creditId = await creditFromAdjustment();
    const before = await computeLotBalance(db, scope, DAY22);
    const plan = await preview(creditId, "1.000");
    expect(plan.lines.every((l) => l.capital === 0)).toBe(true);
    expect(plan.lines.reduce((t, l) => t + l.interest, 0)).toBe(1_000);
    await apply(plan, "1.000");
    const after = await computeLotBalance(db, scope, DAY22);
    expect(after.capital).toBe(before.capital);
    expect(after.interest).toBe(before.interest - 1_000);
  });

  it("cubre la siguiente cuota ya generada entera y lo que sobra sigue disponible", async () => {
    const creditId = await creditWithEverythingPaid();
    const plan = await preview(creditId, "364.600");
    expect(plan).toMatchObject({
      applied: 348_000,
      remaining: 16_600,
      lines: [{ feeId: ENE, interest: 0, capital: 348_000, owedBefore: 348_000, owedAfter: 0 }],
    });
    await apply(plan, "364.600");
    expect(await available(creditId)).toBe(16_600);
    const balance = await computeLotBalance(db, scope, DAY22);
    expect(balance).toMatchObject({ fees: [], total: 0, credit: 16_600 });

    // Ya no hay a qué aplicar lo que queda.
    await expect(preview(creditId, "16.600")).rejects.toThrow(/no tiene cuotas/);
  });
});

describe("registrar una devolución", () => {
  it("todo: lo disponible queda en 0 y las cuotas no cambian", async () => {
    const creditId = await creditFromAdjustment();
    const before = await computeLotBalance(db, scope, DAY22);
    expect(await refund(creditId, "364.600", CREDIT)).toMatchObject({ available: 0 });
    const after = await computeLotBalance(db, scope, DAY22);
    expect(after.credit).toBe(0);
    expect(after.fees).toEqual(before.fees);
    const [credit] = await listLotCredits(db, scope);
    expect(credit?.movements).toMatchObject([
      { kind: "refund", amount: CREDIT, refundedOn: DAY22, refundMethod: "bank_transfer", refundReference: "TRF-001", createdBy: "Admin", cancelledBy: null },
    ]);
  });

  it("parte: el resto sigue disponible", async () => {
    const creditId = await creditFromAdjustment();
    await refund(creditId, "100.000", CREDIT);
    expect(await available(creditId)).toBe(CREDIT - 100_000);
    expect((await getResidentBalance(db, residentSession(), DAY22)).credit).toBe(CREDIT - 100_000);
  });

  it("rechaza una fecha futura o anterior al saldo a favor", async () => {
    const creditId = await creditFromAdjustment();
    const at = (refundedOn: string) =>
      recordCreditRefund(
        db,
        staff(),
        creditRefundSchema.parse({ lotId: L1, creditId, amount: "1.000", refundedOn, method: "other", reference: "Efectivo", expectedAvailable: CREDIT }),
        D22,
      );
    await expect(at("2026-12-23")).rejects.toThrow(/futura/);
    await expect(at("2026-12-17")).rejects.toThrow(/anterior/);
  });
});

describe("lo disponible y la vista previa", () => {
  it("no se aplica ni se devuelve más de lo disponible", async () => {
    const creditId = await creditFromAdjustment();
    await expect(preview(creditId, "364.601")).rejects.toThrow(/más de lo disponible/);
    await expect(refund(creditId, "364.601", CREDIT)).rejects.toThrow(/más de lo disponible/);
    await refund(creditId, "364.600", CREDIT);
    await expect(preview(creditId, "1")).rejects.toThrow(/ya no tiene nada disponible/);
  });

  it("si cambió lo que mostró la vista previa o lo disponible, no registra nada", async () => {
    const creditId = await creditFromAdjustment();
    const plan = await preview(creditId, "100.000");
    // Entre tanto se aplican 1.000 a la mora: la cuota ya no debe lo mismo.
    await apply(await preview(creditId, "1.000"), "1.000");
    await expect(apply(plan, "100.000")).rejects.toThrow(/Lo que se debe cambió/);
    await expect(refund(creditId, "1.000", CREDIT)).rejects.toThrow(/Lo disponible cambió: ahora es \$363\.600/);
    expect(await rows(`select count(*) as n from lot_credit_movements`)).toEqual([{ n: 1 }]);
  });

  it("dos decisiones a la vez sobre el mismo saldo: van una tras otra y la segunda no supera lo disponible", async () => {
    const creditId = await creditFromAdjustment();
    const lock = await sql.hold(`select id from lots where id = '${L1}' for update`);
    const running = Promise.allSettled([refund(creditId, "300.000", CREDIT), refund(creditId, "300.000", CREDIT)]);
    try {
      await lock.waitForWaiters(2);
    } finally {
      await lock.release();
    }
    const results = await running;
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(await available(creditId)).toBe(CREDIT - 300_000);
  });
});

describe("anular", () => {
  it("una aplicación: el importe vuelve a estar disponible y la cuota vuelve a deberlo; no se anula dos veces", async () => {
    const creditId = await creditFromAdjustment();
    const before = await computeLotBalance(db, scope, DAY22);
    const { movementId } = await apply(await preview(creditId, "100.000"), "100.000");

    expect(await cancel(movementId)).toMatchObject({ available: CREDIT });
    expect(await computeLotBalance(db, scope, DAY22)).toEqual(before);
    await expect(cancel(movementId)).rejects.toThrow(/ya fue anulado/);

    const [credit] = await listLotCredits(db, scope);
    expect(credit?.movements).toMatchObject([
      { kind: "application", amount: 100_000, cancelledBy: { note: "Error de digitación" } },
      { kind: "cancellation", amount: 100_000, cancelledMovementId: movementId, note: "Error de digitación" },
    ]);
  });

  it("una devolución: el importe vuelve a estar disponible; una anulación no se anula", async () => {
    const creditId = await creditFromAdjustment();
    const { movementId } = await refund(creditId, "100.000", CREDIT);
    const { movementId: cancellationId } = await cancel(movementId);
    expect(await available(creditId)).toBe(CREDIT);
    await expect(cancel(movementId)).rejects.toThrow(/ya fue anulado/);
    await expect(cancel(cancellationId)).rejects.toThrow(/no se puede anular/);
  });

  it("la base no deja editar, borrar ni anular dos veces", async () => {
    const creditId = await creditFromAdjustment();
    const { movementId } = await refund(creditId, "100.000", CREDIT);
    const { movementId: cancellationId } = await cancel(movementId);
    await expect(sql.exec(`update lot_credit_movements set amount = 1`)).rejects.toThrow(/inmutable/);
    await expect(sql.exec(`delete from lot_credit_movements`)).rejects.toThrow(/inmutable/);
    await expect(
      sql.exec(`insert into lot_credit_movements (id, project_id, lot_id, lot_credit_id, kind, amount, note, cancelled_movement_id, created_by)
        values (uuid(), '${P1}', '${L1}', '${creditId}', 'cancellation', 100000, 'Otra vez', '${movementId}', '${ADMIN}')`),
    ).rejects.toThrow(/Duplicate|duplicad/i);
    await expect(
      sql.exec(`insert into lot_credit_movements (id, project_id, lot_id, lot_credit_id, kind, amount, note, cancelled_movement_id, created_by)
        values (uuid(), '${P1}', '${L1}', '${creditId}', 'cancellation', 100000, 'De una anulación', '${cancellationId}', '${ADMIN}')`),
    ).rejects.toThrow(/Solo se anula/);
  });
});

describe("pago anulado por Wompi", () => {
  /** Laura abona 1.000.000 y Pedro paga el total: el pago de Pedro deja 1.000.000 a favor. Enero ya está generada. */
  async function creditFromPayment(): Promise<string> {
    await createPaymentIntent(db, residentSession(), { mode: "partial", amount: 1_000_000 }, { today: TODAY, now: NOW, newReference: () => "KP-1" });
    await handOverL1ToPedro(sql);
    await createPaymentIntent(db, pedroSession(), { mode: "total" }, { today: TODAY, now: NOW, newReference: () => "KP-2" });
    await approve("KP-1", 1_000_000);
    await approve("KP-2", TOTAL);
    await sql.exec(`insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by, created_at) values
      ('${ENE}', '${P1}', '${L1}', '2027-01-01', 'ordinary', 348000, 'Acta 12', '${ADMIN}', '2026-12-20 12:00:00')`);
    const [id] = await creditIds();
    if (!id) throw new Error("debería haber un saldo a favor");
    return id;
  }

  it("sus aplicaciones dejan de contar y lo ya devuelto se avisa en la alerta, sin inventar un cargo", async () => {
    const creditId = await creditFromPayment();
    await apply(await preview(creditId, "200.000"), "200.000");
    await refund(creditId, "300.000", 800_000);
    expect((await computeLotBalance(db, scope, DAY22)).fees.map((f) => [f.feeId, f.capital])).toEqual([[ENE, 148_000]]);

    const tx = wompiTransaction({ id: "tx-KP-2", reference: "KP-2", amountInCents: TOTAL * 100 });
    expect(await reversePayment(db, { ...tx, status: "voided" })).toBe("reversed");

    const balance = await computeLotBalance(db, scope, DAY22);
    expect(balance.credit).toBe(0);
    expect(balance.credits).toEqual([]);
    // Enero vuelve a deberse completa; las demás, lo que cubría el pago anulado.
    expect(balance.fees.find((f) => f.feeId === ENE)).toMatchObject({ capital: 348_000, creditApplied: 0 });
    expect(balance.capital + balance.interest).toBeGreaterThan(348_000);
    const [credit] = await listLotCredits(db, scope);
    expect(credit).toMatchObject({ reversed: true, available: 0 });

    const [alert] = await rows<{ reason: string }>(`select reason from payment_alerts where kind = 'reversal'`);
    expect(alert?.reason).toContain("$200.000");
    expect(alert?.reason).toContain("ya se habían devuelto $300.000");
    // Ya no se puede decidir sobre él.
    await expect(refund(creditId, "1.000", 0)).rejects.toThrow(/Wompi anuló/);
    await expect(preview(creditId, "1.000")).rejects.toThrow(/Wompi anuló/);
  });
});

describe("permisos y aislamiento", () => {
  it.each(["consejo", "contador"] as const)("%s no decide (solo lectura)", async (role) => {
    const creditId = await creditFromAdjustment();
    const plan = await preview(creditId, "100.000");
    await expect(preview(creditId, "100.000", staff(role))).rejects.toThrow(ForbiddenError);
    await expect(apply(plan, "100.000", staff(role))).rejects.toThrow(ForbiddenError);
    await expect(refund(creditId, "100.000", CREDIT, staff(role))).rejects.toThrow(ForbiddenError);
    const { movementId } = await refund(creditId, "1.000", CREDIT);
    await expect(cancel(movementId, staff(role))).rejects.toThrow(ForbiddenError);
    expect(await available(creditId)).toBe(CREDIT - 1_000);
  });

  it("superadmin sí decide", async () => {
    const creditId = await creditFromAdjustment();
    await expect(refund(creditId, "1.000", CREDIT, staff("superadmin"))).resolves.toMatchObject({ available: CREDIT - 1_000 });
  });

  it("solo en el proyecto y el lote de la sesión", async () => {
    const creditId = await creditFromAdjustment();
    // Otro proyecto: el lote no existe para él.
    await expect(preview(creditId, "1.000", staff("admin", { projectId: P2 }))).rejects.toThrow(/El lote no existe/);
    await expect(refund(creditId, "1.000", CREDIT, staff("admin", { projectId: P2 }))).rejects.toThrow(/El lote no existe/);
    await expect(refund(creditId, "1.000", CREDIT, staff("admin", { projectId: P2 }), L3)).rejects.toThrow(/no existe/);
    // Otro lote del mismo proyecto: el saldo no es suyo.
    await expect(preview(creditId, "1.000", staff(), L2)).rejects.toThrow(/no existe en este lote/);
    await expect(refund(creditId, "1.000", CREDIT, staff(), L2)).rejects.toThrow(/no existe en este lote/);
    expect(await listLotCredits(db, { projectId: P2, lotId: L1 })).toEqual([]);
    expect(await available(creditId)).toBe(CREDIT);
  });
});

describe("audit_log", () => {
  it("cada decisión queda registrada con antes y después", async () => {
    const creditId = await creditFromAdjustment();
    const { movementId } = await apply(await preview(creditId, "100.000"), "100.000");
    await refund(creditId, "50.000", CREDIT - 100_000);
    await cancel(movementId);
    const audit = await rows<{ action: string; entity_id: string; before: string | null; after: string }>(
      `select action, entity_id, \`before\`, \`after\` from audit_log where entity_type = 'lot_credit' and action <> 'lot_credit.created' order by created_at, id`,
    );
    const parsed = audit.map((a) => ({
      action: a.action,
      entityId: a.entity_id,
      before: typeof a.before === "string" ? JSON.parse(a.before) : a.before,
      after: typeof a.after === "string" ? JSON.parse(a.after) : a.after,
    }));
    expect(parsed.map((a) => a.action).sort()).toEqual(["lot_credit.applied", "lot_credit.movement_cancelled", "lot_credit.refunded"]);
    expect(parsed.every((a) => a.entityId === creditId)).toBe(true);
    expect(parsed.find((a) => a.action === "lot_credit.applied")).toMatchObject({
      before: { available: CREDIT },
      after: { movementId, applied: 100_000, available: CREDIT - 100_000 },
    });
    expect(parsed.find((a) => a.action === "lot_credit.refunded")).toMatchObject({
      before: { available: CREDIT - 100_000 },
      after: { amount: 50_000, available: CREDIT - 150_000, method: "bank_transfer", reference: "TRF-001" },
    });
    expect(parsed.find((a) => a.action === "lot_credit.movement_cancelled")).toMatchObject({
      before: { movementId, kind: "application", amount: 100_000 },
      after: { cancelledMovementId: movementId, reason: "Error de digitación", available: CREDIT - 50_000 },
    });
  });
});

describe("parámetros de mora usados al aplicar", () => {
  /**
   * Saldo a favor de $50.000 de un pago sembrado sin imputación ni parámetros usados
   * (`rate_usages` vacía): ningún pago ha usado el IBC, la tasa ni los días del proyecto.
   */
  async function creditWithoutPayments(): Promise<string> {
    const intent = "60000000-0000-4000-8000-000000000001";
    const payment = "60000000-0000-4000-8000-000000000002";
    const credit = "60000000-0000-4000-8000-000000000003";
    await sql.exec(`
      insert into payment_intents (id, project_id, lot_id, resident_id, provider, reference, amount, status, provider_transaction_id, finalized_at, created_at, expires_at)
        values ('${intent}', '${P1}', '${L1}', '30000000-0000-4000-8000-000000000001', 'wompi', 'KP-SEED', 50000, 'approved', 'tx-seed', '2026-12-18 15:00:00', '2026-12-18 14:00:00', '2026-12-18 16:00:00');
      insert into payments (id, project_id, lot_id, intent_id, provider, provider_transaction_id, payment_method, amount, paid_at)
        values ('${payment}', '${P1}', '${L1}', '${intent}', 'wompi', 'tx-seed', 'PSE', 50000, '2026-12-18 15:00:00');
      insert into lot_credits (id, project_id, lot_id, payment_id, amount, credited_at)
        values ('${credit}', '${P1}', '${L1}', '${payment}', 50000, '2026-12-18 15:00:00');
    `);
    return credit;
  }

  const settings = (over: Record<string, string>) =>
    billingSettingsSchema.parse({
      lateInterestRatePct: "25",
      feeDueDay: "1",
      feeGraceDay: "5",
      minPartialPayment: "50.000",
      checkoutTtlMinutes: "30",
      checkoutReuseMarginMinutes: "10",
      ...over,
    });
  const ibcOf = async (month: string) => (await listIbcMonths(db, DAY22)).find((m) => m.month === month);

  it("tras aplicar un saldo que paga mora, el IBC, la tasa y los días solo se corrigen hacia adelante, como tras un pago", async () => {
    const creditId = await creditWithoutPayments();
    expect(await rows(`select count(*) as n from rate_usages`)).toEqual([{ n: 0 }]);
    expect((await ibcOf("2026-10-01"))?.usedUntil).toBeNull();
    expect(await getBillingSettings(db, staff())).toMatchObject({ lateRateUsedUntil: null, feeDaysUsedUntil: null });

    const plan = await preview(creditId, "50.000");
    expect(plan.lines[0]).toMatchObject({ feeId: OCT });
    expect(plan.lines.reduce((t, l) => t + l.interest, 0)).toBeGreaterThan(0);
    const { movementId } = await apply(plan, "50.000");

    expect(
      await rows(`select kind, cast(month as char) as month, cast(used_until as char) as used_until from lot_credit_rate_usages
        where movement_id = '${movementId}' order by kind, month`),
    ).toEqual([
      { kind: "ibc", month: "2026-10-01", used_until: DAY22 },
      { kind: "ibc", month: "2026-11-01", used_until: DAY22 },
      { kind: "ibc", month: "2026-12-01", used_until: DAY22 },
      { kind: "late_rate", month: "1900-01-01", used_until: DAY22 },
      { kind: "fee_days", month: "1900-01-01", used_until: DAY22 },
    ]);
    expect((await ibcOf("2026-10-01"))?.usedUntil).toBe(DAY22);
    expect(await getBillingSettings(db, staff())).toMatchObject({ lateRateUsedUntil: DAY22, feeDaysUsedUntil: DAY22 });

    // No se editan directamente, ni desde el panel ni en la base.
    await expect(recordIbcRate(db, staff(), ibcRateSchema.parse({ month: "2026-10", ratePct: "18" }), DAY22)).rejects.toThrow(/ya se usó/);
    await expect(updateBillingSettings(db, staff(), settings({ lateInterestRatePct: "20" }), DAY22)).rejects.toThrow(/ya se usó/);
    await expect(updateBillingSettings(db, staff(), settings({ feeGraceDay: "6" }), DAY22)).rejects.toThrow(/ya se usaron/);
    await expect(sql.exec(`update ibc_rates set rate_pct = 18 where month = '2026-10-01'`)).rejects.toThrow(/ya se usó/);
    await expect(sql.exec(`delete from ibc_rates where month = '2026-10-01'`)).rejects.toThrow(/ya se usó/);
    await expect(sql.exec(`update projects set late_interest_rate_pct = 20 where id = '${P1}'`)).rejects.toThrow(/ya se usó/);
    await expect(sql.exec(`update projects set fee_grace_day = 6 where id = '${P1}'`)).rejects.toThrow(/ya se usaron/);

    // Solo con una corrección que rija después del último día liquidado.
    const rate = lateRateCorrectionSchema.parse({ ratePct: "20", effectiveFrom: DAY22, reason: "Acta 14 de la asamblea" });
    await expect(recordLateRateCorrection(db, staff(), rate, DAY22)).rejects.toThrow(/2026-12-23/);
    await expect(
      sql.exec(`insert into rate_corrections (id, kind, project_id, rate_pct, effective_from, reason, recorded_by)
        values (uuid(), 'late_rate', '${P1}', 20, '${DAY22}', 'Directo', '${ADMIN}')`),
    ).rejects.toThrow(/después del último día ya liquidado/);
    await recordLateRateCorrection(db, staff(), { ...rate, effectiveFrom: "2026-12-23" }, DAY22);

    const days = feeDaysCorrectionSchema.parse({ dueDay: "1", graceDay: "6", effectiveFrom: "2026-12", reason: "Acta 14 de la asamblea" });
    await expect(recordFeeDaysCorrection(db, staff(), days, DAY22)).rejects.toThrow(/cuotas de 2027-01/);
    await expect(
      sql.exec(`insert into fee_day_corrections (id, project_id, effective_from, due_day, grace_day, reason, recorded_by)
        values (uuid(), '${P1}', '2026-12-01', 1, 6, 'Directo', '${ADMIN}')`),
    ).rejects.toThrow(/después del último día ya liquidado/);
    await recordFeeDaysCorrection(db, staff(), { ...days, effectiveFrom: "2027-01-01" }, DAY22);
  });

  it("la base no deja editar ni borrar los parámetros usados de una aplicación", async () => {
    const creditId = await creditWithoutPayments();
    await apply(await preview(creditId, "50.000"), "50.000");
    await expect(sql.exec(`update lot_credit_rate_usages set used_until = '2026-12-01'`)).rejects.toThrow(/inmutable/);
    await expect(sql.exec(`delete from lot_credit_rate_usages`)).rejects.toThrow(/inmutable/);
  });
});
