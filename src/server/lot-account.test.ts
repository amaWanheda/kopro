import { beforeEach, describe, expect, it, vi } from "vitest";

import { manualAdjustmentSchema } from "@/lib/validation/adjustments";
import { ADMIN, DIC, L1, L2, L3, NOV, NOW, OCT, P1, P2, handOverL1ToPedro, pedroSession, residentSession, seedPaymentsFixture, TODAY, TOTAL } from "@/test/payments-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { EVENTS_SECRET, signedWompiEvent, wompiTransaction } from "@/test/wompi-webhook";

import { recordManualAdjustment } from "./adjustments";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { getLotAccount } from "./lot-account";
import { createPaymentIntent } from "./payments/intents";
import { getResidentBalance, toResidentBalance } from "./payments/lot-fees";
import { handleWompiWebhook } from "./payments/webhook";

const shared = sharedTestDb();

let sql: TestSql;
let db: Db;

const staff = (role: ProjectSession["role"] = "admin", over: Partial<ProjectSession> = {}): ProjectSession => ({
  authUserId: ADMIN,
  userName: "Ana",
  role,
  projectId: P1,
  projectName: "Proyecto A",
  ...over,
});

/** Wompi aprueba el intento `reference` el 18/12. */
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

/** Laura abona `amount` el 18/12 por Wompi. */
async function pay(amount: number, reference: string) {
  await createPaymentIntent(db, residentSession(), { mode: "partial", amount }, { today: TODAY, now: NOW, newReference: () => reference });
  await approve(reference, amount);
}

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
});

describe("estado de cuenta del lote", () => {
  it("cuotas pendientes con capital, mora y fechas, ajustes y pagos con su imputación; igual que el portal", async () => {
    // Caso real: primero el pago y después el ajuste. Diciembre ya pagó 3.618 de mora sobre 348.000;
    // sobre 300.000 desde el origen serían 3.119: los 499 de más quedan a favor del lote.
    await pay(400_000, "KP-1");
    await recordManualAdjustment(
      db,
      staff(),
      manualAdjustmentSchema.parse({ feeId: DIC, lotId: L1, amount: "-48.000", reason: "Corrección del acta" }),
      NOW,
    );

    const account = await getLotAccount(db, staff(), L1, TODAY);
    expect(account?.lot).toEqual({ id: L1, blockNumber: "4", lotNumber: "12", status: "available" });
    if (!account?.balance.ok) throw new Error("debería calcular el saldo");
    const balance = account.balance.data;

    // El residente ve las mismas cifras, solo de las cuotas visibles hoy.
    expect(toResidentBalance(balance)).toEqual(await getResidentBalance(db, residentSession(), TODAY));
    expect(balance.due).toEqual(await getResidentBalance(db, residentSession(), TODAY));
    // Los 499 a favor no se aplican solos: quedan disponibles y las cuotas se deben completas.
    expect(balance.credit).toBe(499);
    expect(balance.fees.map((f) => [f.feeId, f.capital, f.interest, f.dueDate, f.graceUntil, f.creditApplied])).toEqual([
      [NOV, 326_220, 0, "2026-11-01", "2026-11-05", 0],
      [DIC, 300_000, 0, "2026-12-01", "2026-12-05", 0],
    ]);
    expect(balance.upcoming).toEqual([]);
    expect(account.credits).toMatchObject([
      { amount: 499, available: 499, reversed: false, origin: { kind: "adjustment", reason: "Corrección del acta", fee: { id: DIC } }, movements: [] },
    ]);

    // La imputación del pago no cambia: el pago es inmutable.
    expect(account.payments).toMatchObject([
      {
        reference: "KP-1",
        amount: 400_000,
        status: "applied",
        allocations: [
          { feeId: OCT, interest: 16_600, capital: 348_000 },
          { feeId: NOV, interest: 10_002, capital: 21_780 },
          { feeId: DIC, interest: 3_618, capital: 0 },
        ],
      },
    ]);
    expect(account.adjustments).toMatchObject([
      {
        kind: "manual",
        amount: -48_000,
        reason: "Corrección del acta",
        credit: 499,
        fee: { id: DIC, period: "2026-12-01", kind: "ordinary" },
      },
    ]);
  });

  it("saldo a favor disponible, igual que el portal", async () => {
    // Laura abona 1.000.000; el lote pasa a Pedro, que paga el total: lo que sobra queda a favor del lote.
    await createPaymentIntent(db, residentSession(), { mode: "partial", amount: 1_000_000 }, { today: TODAY, now: NOW, newReference: () => "KP-1" });
    await handOverL1ToPedro(sql);
    await createPaymentIntent(db, pedroSession(), { mode: "total" }, { today: TODAY, now: NOW, newReference: () => "KP-2" });
    await approve("KP-1", 1_000_000);
    await approve("KP-2", TOTAL);

    const account = await getLotAccount(db, staff(), L1, TODAY);
    if (!account?.balance.ok) throw new Error("debería calcular el saldo");
    expect(account.balance.data).toMatchObject({ fees: [], total: 0, credit: 1_000_000 });
    expect(toResidentBalance(account.balance.data)).toEqual(await getResidentBalance(db, residentSession(), TODAY));
    expect(account.payments.map((p) => [p.reference, p.credit])).toEqual(
      expect.arrayContaining([
        ["KP-1", 0],
        ["KP-2", 1_000_000],
      ]),
    );
  });

  it("si falta el IBC de un mes, dice cuál (no el mensaje genérico del residente)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // L2 tiene una cuota de septiembre y no hay IBC de septiembre.
    const account = await getLotAccount(db, staff(), L2, TODAY);
    expect(account?.balance).toEqual({ ok: false, missingParameter: "Falta registrar el IBC certificado de 2026-09." });
    expect(account?.payments).toEqual([]);
  });

  it("si falta el IBC del mes en curso, no toma el del mes anterior: dice cuál falta", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await sql.exec(`delete from ibc_rates where month = '2026-12-01'`);
    expect((await getLotAccount(db, staff(), L1, TODAY))?.balance).toEqual({
      ok: false,
      missingParameter: "Falta registrar el IBC certificado de 2026-12.",
    });
  });
});

describe("lo que se debe hoy: ventana de 5 días", () => {
  const ENE = "40000000-0000-4000-8000-000000000013";
  const addJanuary = () =>
    sql.exec(`insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by, created_at) values
      ('${ENE}', '${P1}', '${L1}', '2027-01-01', 'ordinary', 348000, 'Acta 12', '${ADMIN}', '2026-12-20 12:00:00')`);

  async function due(asOf: string) {
    const account = await getLotAccount(db, staff(), L1, asOf);
    if (!account?.balance.ok) throw new Error("debería calcular el saldo");
    const { due, upcoming } = account.balance.data;
    // Siempre lo mismo que ve y paga el residente.
    expect(due).toEqual(await getResidentBalance(db, residentSession(), asOf));
    return { due, upcoming };
  }

  it("con diciembre pagada: el 26/12 se debe $0 y enero es futura; el 27/12 se debe solo enero", async () => {
    await pay(TOTAL, "KP-1");
    await addJanuary();

    const dec26 = await due("2026-12-26");
    expect(dec26.due).toMatchObject({ fees: [], capital: 0, interest: 0, total: 0 });
    expect(dec26.upcoming.map((f) => [f.feeId, f.capital, f.interest])).toEqual([[ENE, 348_000, 0]]);

    const dec27 = await due("2026-12-27");
    expect(dec27.due).toMatchObject({ capital: 348_000, interest: 0, total: 348_000 });
    expect(dec27.due.fees.map((f) => f.feeId)).toEqual([ENE]);
    expect(dec27.upcoming).toEqual([]);
  });

  it("una cuota vencida suma con su mora; la futura va aparte y no suma", async () => {
    await addJanuary();
    const dec26 = await due("2026-12-26");
    expect(dec26.due.fees.map((f) => f.feeId)).toEqual([OCT, NOV, DIC]);
    expect(dec26.due.interest).toBeGreaterThan(16_600 + 10_002 + 3_618);
    expect(dec26.due.total).toBe(3 * 348_000 + dec26.due.interest);
    expect(dec26.upcoming.map((f) => f.feeId)).toEqual([ENE]);

    const dec27 = await due("2026-12-27");
    expect(dec27.due.fees.map((f) => f.feeId)).toEqual([OCT, NOV, DIC, ENE]);
    expect(dec27.due.capital).toBe(4 * 348_000);
  });
});

describe("permisos y aislamiento", () => {
  it.each(["superadmin", "admin", "consejo", "contador"] as const)("%s puede verlo", async (role) => {
    expect((await getLotAccount(db, staff(role), L1, TODAY))?.lot.id).toBe(L1);
  });


  it("solo lotes del proyecto de la sesión", async () => {
    expect(await getLotAccount(db, staff(), L3, TODAY)).toBeNull();
    expect(await getLotAccount(db, staff("admin", { projectId: P2 }), L1, TODAY)).toBeNull();
    expect(await getLotAccount(db, staff(), "no-es-un-id", TODAY)).toBeNull();
    expect(await getLotAccount(db, staff(), "00000000-0000-4000-8000-000000000000", TODAY)).toBeNull();
  });
});
