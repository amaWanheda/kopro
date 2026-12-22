import { beforeEach, describe, expect, it } from "vitest";

import { feeFiltersSchema, feeMonthEditConfirmSchema, feeMonthEditSchema } from "@/lib/validation/fees";
import { createResidentSchema } from "@/lib/validation/resident";
import {
  ADMIN,
  DIC,
  L1,
  L3,
  NOW,
  P1,
  P2,
  R2,
  residentSession,
  seedPaymentsFixture,
  TODAY,
  TOTAL,
} from "@/test/payments-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { EVENTS_SECRET, signedWompiEvent, wompiTransaction } from "@/test/wompi-webhook";

import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { editFeeMonth, listFeeGroups, monthChangeDifference, previewFeeMonthEdit } from "./fees";
import { createPaymentIntent } from "./payments/intents";
import { computeLotBalance } from "./payments/lot-fees";
import { handleWompiWebhook } from "./payments/webhook";
import { createResident } from "./residents";
import { ForbiddenError } from "./session";

const shared = sharedTestDb();

/**
 * Hoy 18/12/2026. Diciembre de P1 ($348.000) lo tienen L1 (Laura, del fixture),
 * L4 (completa) y L5 (proporcional, $157.161: asignada el 18). L7 está
 * disponible y sin residente. Noviembre ya pasó.
 */
const L4 = "20000000-0000-4000-8000-000000000004";
const L5 = "20000000-0000-4000-8000-000000000005";
const L7 = "20000000-0000-4000-8000-000000000007";
const R3 = "30000000-0000-4000-8000-000000000003";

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
const p2 = staff("admin", { projectId: P2, projectName: "Proyecto B" });
const change = (amount: string, period = "2026-12-01") => feeMonthEditSchema.parse({ period, amount });
const confirm = (amount: string, expectedLots = 3, period = "2026-12-01") =>
  feeMonthEditConfirmSchema.parse({ period, amount, expectedLots });
const rows = async <T = Record<string, unknown>>(statement: string) => (await sql.query<T>(statement)).rows;
const monthAdjustments = () =>
  rows<{ lot_id: string; amount: number; reason: string }>(
    `select lot_id, amount, reason from adjustments where fee_month_id is not null order by lot_id, created_at`,
  );

/** Laura paga todo lo que debe el 18/12 (octubre a diciembre con su mora): diciembre queda pagado. */
async function lauraPaysEverything() {
  await createPaymentIntent(db, residentSession(), { mode: "partial", amount: TOTAL }, { today: TODAY, now: NOW, newReference: () => "KP-1" });
  const tx = wompiTransaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100 });
  const status = await handleWompiWebhook(
    db,
    signedWompiEvent({ ...tx, status: "APPROVED" }, { timestamp: Math.floor(NOW.getTime() / 1000) }),
    null,
    { eventsSecret: EVENTS_SECRET, environment: "sandbox", getTransaction: async () => tx },
  );
  expect(status).toBe(200);
}

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  await sql.exec(`
    insert into lots (id, project_id, block_number, lot_number, area_m2, location, status) values
      ('${L4}', '${P1}', '5', '1', 100, 'middle', 'sold'), ('${L5}', '${P1}', '5', '2', 100, 'middle', 'sold'),
      ('${L7}', '${P1}', '5', '7', 100, 'middle', 'available');
    insert into residents (id, project_id, full_name, document_hash, document_last4) values
      ('${R3}', '${P1}', 'Marta Díaz', '${"c".repeat(64)}', '1111');
    insert into lot_residents (project_id, lot_id, resident_id, relation) values
      ('${P1}', '${L4}', '${R3}', 'owner'), ('${P1}', '${L5}', '${R2}', 'owner');
    insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by, assigned_on) values
      (uuid(), '${P1}', '${L4}', '2026-12-01', 'ordinary', 348000, 'Acta 12', '${ADMIN}', null),
      (uuid(), '${P1}', '${L5}', '2026-12-01', 'ordinary', 157161, 'Acta 12', '${ADMIN}', '2026-12-18');
  `);
});

describe("diferencia de cada lote", () => {
  it("completa: la diferencia exacta; proporcional: en la misma proporción, redondeada una vez", () => {
    expect(monthChangeDifference(348_000, 348_000, 400_000)).toBe(52_000);
    expect(monthChangeDifference(348_000, 348_000, 300_000)).toBe(-48_000);
    // 157.161 × 400.000 / 348.000 = 180.644,83 → 180.645.
    expect(monthChangeDifference(157_161, 348_000, 400_000)).toBe(23_484);
    // Volver al monto anterior deja la proporcional donde estaba.
    expect(monthChangeDifference(180_645, 400_000, 348_000)).toBe(-23_484);
  });
});

describe("subir el monto", () => {
  it("vista previa: anterior y nuevo, lotes afectados y cuántos ya pagaron; no escribe nada", async () => {
    expect(await previewFeeMonthEdit(db, staff(), change("400.000"), NOW)).toEqual({
      period: "2026-12-01",
      previousAmount: 348_000,
      newAmount: 400_000,
      lots: 3,
      paidLots: 0,
      totalDifference: 52_000 * 2 + 23_484,
      credit: 0,
    });
    expect(await monthAdjustments()).toEqual([]);
    expect(await rows(`select count(*) as n from audit_log`)).toEqual([{ n: 0 }]);
  });

  it("un ajuste por lote con la diferencia; las cuotas no se tocan; la mora se recalcula", async () => {
    expect(await editFeeMonth(db, staff(), confirm("400.000"), NOW)).toEqual({
      adjusted: 3,
      totalDifference: 127_484,
      credit: 0,
    });
    const reason = "Cambio de cuota de diciembre de 2026";
    expect(await monthAdjustments()).toEqual(
      [
        { lot_id: L1, amount: 52_000, reason },
        { lot_id: L4, amount: 52_000, reason },
        { lot_id: L5, amount: 23_484, reason },
      ].sort((a, b) => a.lot_id.localeCompare(b.lot_id)),
    );
    // Las filas de cargos por lote siguen como se generaron.
    expect(
      await rows(`select lot_id, amount from fees where period = '2026-12-01' and project_id = '${P1}' order by lot_id`),
    ).toEqual([
      { lot_id: L1, amount: 348_000 },
      { lot_id: L4, amount: 348_000 },
      { lot_id: L5, amount: 157_161 },
    ]);
    expect(await rows(`select amount from fee_months where project_id = '${P1}' and period = '2026-12-01'`)).toEqual([
      { amount: 400_000 },
    ]);
    // Mora sobre el capital ajustado: $400.000 del 2 al 18 (17 días) al 25 % EA = $4.158.
    const balance = await computeLotBalance(db, { projectId: P1, lotId: L4 }, TODAY);
    expect(balance.fees.map((f) => [f.period, f.capital, f.interest])).toEqual([["2026-12-01", 400_000, 4_158]]);
    // La lista muestra el valor vigente del mes.
    const [december] = (await listFeeGroups(db, staff(), feeFiltersSchema.parse({ period: "2026-12" }), TODAY)).rows;
    expect(december).toMatchObject({ amount: 400_000, lots: 3, totalAmount: 400_000 * 2 + 180_645, editable: true });
  });

  it("queda en audit_log: antes, después y número de lotes", async () => {
    await editFeeMonth(db, staff(), confirm("400.000"), NOW);
    const [entry] = await rows<{ actor_user_id: string; project_id: string; before: unknown; after: unknown }>(
      `select actor_user_id, project_id, \`before\`, \`after\` from audit_log where action = 'fee_month.updated'`,
    );
    expect(entry).toEqual({
      actor_user_id: ADMIN,
      project_id: P1,
      before: { period: "2026-12-01", amount: 348_000 },
      after: { period: "2026-12-01", amount: 400_000, lots: 3, adjustedLots: 3, totalDifference: 127_484, credit: 0 },
    });
    // Y cada ajuste, con el cambio de mes que lo originó.
    const adjustmentsAudit = await rows<{ after: { feeMonthId?: string } }>(
      `select after from audit_log where action = 'adjustment.created'`,
    );
    expect(adjustmentsAudit).toHaveLength(3);
    expect(adjustmentsAudit.every((a) => typeof a.after.feeMonthId === "string")).toBe(true);
  });

  it("volver al monto anterior deja cada lote como estaba", async () => {
    await editFeeMonth(db, staff(), confirm("400.000"), NOW);
    await editFeeMonth(db, staff(), confirm("348.000"), NOW);
    const net = await rows<{ lot_id: string; total: number }>(
      `select lot_id, cast(sum(amount) as signed) as total from adjustments where fee_month_id is not null group by lot_id order by lot_id`,
    );
    expect(net.every((n) => n.total === 0)).toBe(true);
  });
});

describe("bajar el monto", () => {
  it("un lote que ya pagó la cuota queda con saldo a favor; los demás, con menos deuda", async () => {
    await lauraPaysEverything();
    // 157.161 × 300.000 / 348.000 = 135.483,62 → 135.484: −21.677.
    expect(await previewFeeMonthEdit(db, staff(), change("300.000"), NOW)).toEqual({
      period: "2026-12-01",
      previousAmount: 348_000,
      newAmount: 300_000,
      lots: 3,
      paidLots: 1,
      totalDifference: -48_000 * 2 - 21_677,
      // Laura: $48.000 de capital y $499 de mora pagados de más (3.618 − 3.119).
      credit: 48_499,
    });

    expect(await editFeeMonth(db, staff(), confirm("300.000"), NOW)).toMatchObject({ adjusted: 3, credit: 48_499 });
    expect(await rows(`select lot_id, amount from lot_credits where adjustment_id is not null`)).toEqual([
      { lot_id: L1, amount: 48_499 },
    ]);
    const laura = await computeLotBalance(db, { projectId: P1, lotId: L1 }, TODAY);
    // Diciembre queda saldado: ya no aparece entre las cuotas pendientes.
    expect(laura.fees.some((f) => f.feeId === DIC)).toBe(false);
    expect(laura.credit).toBe(48_499);
    const l4 = await computeLotBalance(db, { projectId: P1, lotId: L4 }, TODAY);
    expect(l4.fees.map((f) => [f.capital, f.interest])).toEqual([[300_000, 3_119]]);
  });
});

describe("lotes asignados después", () => {
  it("reciben la cuota del mes con el monto nuevo", async () => {
    await editFeeMonth(db, staff(), confirm("400.000"), NOW);
    await createResident(
      { db, session: staff(), secret: "s".repeat(32), now: NOW },
      createResidentSchema.parse({
        fullName: "Pablo Ríos",
        cedula: "79000111",
        phone: "",
        email: "",
        consentDate: "2026-12-01",
        consentChannel: "paper",
        lots: [{ lotId: L7, relation: "owner" }],
      }),
      { option: "full" },
    );
    expect(await rows(`select cast(period as char) as period, amount from fees where lot_id = '${L7}'`)).toEqual([
      { period: "2026-12-01", amount: 400_000 },
    ]);
  });
});

describe("solo el mes en curso y los futuros (America/Bogota)", () => {
  it("un mes pasado no se puede editar, aunque llegue la petición; no muestra el botón", async () => {
    const message = "Noviembre de 2026 ya pasó: solo se puede editar el monto del mes en curso y de los futuros.";
    await expect(previewFeeMonthEdit(db, staff(), change("400.000", "2026-11-01"), NOW)).rejects.toThrow(message);
    await expect(editFeeMonth(db, staff(), confirm("400.000", 1, "2026-11-01"), NOW)).rejects.toThrow(message);
    expect(await monthAdjustments()).toEqual([]);
    expect(await rows(`select amount from fee_months where project_id = '${P1}' and period = '2026-11-01'`)).toEqual([
      { amount: 348_000 },
    ]);
    const groups = (await listFeeGroups(db, staff(), feeFiltersSchema.parse({}), TODAY)).rows;
    expect(groups.map((g) => [g.period, g.editable])).toEqual([
      ["2026-12-01", true],
      ["2026-11-01", false],
      ["2026-10-01", false],
      ["2026-09-01", false],
    ]);
  });

  it("el cambio de mes es a medianoche de Bogotá, no de UTC", async () => {
    // 31/12 a las 11:59 p. m. en Bogotá (ya 1/1 en UTC): diciembre aún es el mes en curso.
    await expect(previewFeeMonthEdit(db, staff(), change("400.000"), new Date("2027-01-01T04:59:00Z"))).resolves.toMatchObject({
      lots: 3,
    });
    // 1/1 a las 12:00 a. m. en Bogotá: diciembre ya pasó.
    await expect(previewFeeMonthEdit(db, staff(), change("400.000"), new Date("2027-01-01T05:00:00Z"))).rejects.toThrow(
      /ya pasó/,
    );
  });

  it("rechaza el mismo monto, un mes sin cuota y lotes que cambiaron desde la vista previa", async () => {
    await expect(previewFeeMonthEdit(db, staff(), change("348.000"), NOW)).rejects.toThrow(/igual al actual/);
    await expect(previewFeeMonthEdit(db, staff(), change("400.000", "2027-05-01"), NOW)).rejects.toThrow(
      "Mayo de 2027 no tiene cuota ordinaria en este proyecto.",
    );
    await expect(editFeeMonth(db, staff(), confirm("400.000", 2), NOW)).rejects.toThrow(/cambiaron desde la vista previa/);
    expect(await monthAdjustments()).toEqual([]);
  });
});

describe("permisos y aislamiento por proyecto", () => {
  it.each(["consejo", "contador"] as const)("%s no puede ver la vista previa ni editar", async (role) => {
    await expect(previewFeeMonthEdit(db, staff(role), change("400.000"), NOW)).rejects.toThrow(ForbiddenError);
    await expect(editFeeMonth(db, staff(role), confirm("400.000"), NOW)).rejects.toThrow(ForbiddenError);
    expect(await monthAdjustments()).toEqual([]);
  });

  it("superadmin puede editar", async () => {
    expect(await editFeeMonth(db, staff("superadmin"), confirm("400.000"), NOW)).toMatchObject({ adjusted: 3 });
  });

  it("solo edita el mes del proyecto de la sesión", async () => {
    // P2 no tiene diciembre: no puede tocar el de P1.
    await expect(previewFeeMonthEdit(db, p2, change("400.000"), NOW)).rejects.toThrow(/no tiene cuota ordinaria/);
    // Con su propio diciembre, editarlo no afecta a P1.
    await sql.exec(`insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by)
      values (uuid(), '${P2}', '${L3}', '2026-12-01', 'ordinary', 200000, 'Acta 1', '${ADMIN}')`);
    expect(await editFeeMonth(db, p2, confirm("250.000", 1), NOW)).toMatchObject({ adjusted: 1, totalDifference: 50_000 });
    expect(await monthAdjustments()).toEqual([{ lot_id: L3, amount: 50_000, reason: "Cambio de cuota de diciembre de 2026" }]);
    expect(
      await rows(`select project_id, amount from fee_months where period = '2026-12-01' order by amount`),
    ).toEqual([
      { project_id: P2, amount: 250_000 },
      { project_id: P1, amount: 348_000 },
    ]);
  });
});
