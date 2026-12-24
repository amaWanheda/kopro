import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  billingSettingsSchema,
  feeDaysCorrectionSchema,
  ibcCorrectionSchema,
  ibcRateSchema,
} from "@/lib/validation/billing";
import { ADMIN, FIXTURE_IBC, NOW, P1, residentSession, seedPaymentsFixture, TODAY } from "@/test/payments-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { EVENTS_SECRET, signedWompiEvent, wompiTransaction } from "@/test/wompi-webhook";

import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import {
  getBillingSettings,
  listIbcMonths,
  recordFeeDaysCorrection,
  recordIbcCorrection,
  recordIbcRate,
  updateBillingSettings,
} from "./billing-settings";
import { UserError } from "./errors";
import { createPaymentIntent } from "./payments/intents";
import { getResidentBalance } from "./payments/lot-fees";
import { handleWompiWebhook } from "./payments/webhook";
import type { WompiTransaction } from "./payments/wompi/client";
import { ForbiddenError } from "./session";

const shared = sharedTestDb();

let sql: TestSql;
let db: Db;
let wompi: Map<string, WompiTransaction>;

const admin = (role: ProjectSession["role"] = "admin"): ProjectSession => ({
  authUserId: ADMIN,
  userName: "Ana",
  role,
  projectId: P1,
  projectName: "Proyecto A",
});

const rows = async <T = Record<string, unknown>>(statement: string) => (await sql.query<T>(statement)).rows;

/** Laura abona $500.000 el 18/12/2026: liquida mora con el IBC de oct–dic (tasa 1,5 × IBC). */
async function applyPartialPayment() {
  await createPaymentIntent(db, residentSession(), { mode: "partial", amount: 500_000 }, { today: TODAY, now: NOW, newReference: () => "KP-1" });
  const tx = wompiTransaction({ id: "tx-1", reference: "KP-1", amountInCents: 500_000 * 100 });
  wompi.set(tx.id, tx);
  const status = await handleWompiWebhook(db, signedWompiEvent({ ...tx, status: "APPROVED" }), null, {
    eventsSecret: EVENTS_SECRET,
    environment: "sandbox",
    getTransaction: async (id) => wompi.get(id) ?? null,
  });
  expect(status).toBe(200);
}

const ibcCorrection = (over: Record<string, string> = {}) =>
  ibcCorrectionSchema.parse({ month: "2026-12-01", ratePct: "12", effectiveFrom: "2026-12-19", reason: "Error de digitación", ...over });

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  wompi = new Map();
  vi.restoreAllMocks();
});

describe("IBC en uso: sin cambios retroactivos", () => {
  it("un IBC ya usado en un pago aplicado no se edita ni se borra (servidor y trigger)", async () => {
    await applyPartialPayment();
    await expect(
      recordIbcRate(db, admin(), ibcRateSchema.parse({ month: "2026-12", ratePct: "18" }), TODAY),
    ).rejects.toThrow(/ya se usó en pagos aplicados/);
    await expect(sql.exec(`update ibc_rates set rate_pct = 18 where month = '2026-12-01'`)).rejects.toThrow(/registra una corrección/);
    await expect(sql.exec(`delete from ibc_rates where month = '2026-11-01'`)).rejects.toThrow(/registra una corrección/);
    expect(await rows(`select cast(rate_pct as char) as rate_pct from ibc_rates where month = '2026-12-01'`)).toEqual([{ rate_pct: "16.6667" }]);

    // Uno que no se ha usado sí se edita, con antes y después en la bitácora.
    await recordIbcRate(db, admin(), ibcRateSchema.parse({ month: "2027-01", ratePct: "17" }), TODAY);
    await recordIbcRate(db, admin(), ibcRateSchema.parse({ month: "2027-01", ratePct: "17.2" }), TODAY);
    expect(await rows(`select cast(rate_pct as char) as rate_pct from ibc_rates where month = '2027-01-01'`)).toEqual([{ rate_pct: "17.2000" }]);

    const [dec] = (await listIbcMonths(db, TODAY)).filter((m) => m.month === "2026-12-01");
    expect(dec).toMatchObject({ usedUntil: TODAY, corrections: [] });
  });

  it("tras un pago aplicado solo quedan en uso el IBC y los días: los demás parámetros se editan", async () => {
    await applyPartialPayment();
    const kinds = await rows<{ kind: string }>(`select distinct cast(kind as char) as kind from rate_usages order by kind`);
    expect(kinds).toEqual([{ kind: "fee_days" }, { kind: "ibc" }]);
    const base = { feeDueDay: "1", feeGraceDay: "5", checkoutTtlMinutes: "30", checkoutReuseMarginMinutes: "10" };
    await updateBillingSettings(db, admin(), billingSettingsSchema.parse({ ...base, minPartialPayment: "60.000" }));
    expect(await getBillingSettings(db, admin())).toMatchObject({ minPartialPayment: 60_000, feeDaysUsedUntil: TODAY });
  });
});

describe("corrección hacia adelante", () => {
  it("IBC: rige solo desde después del último día liquidado; el saldo hasta ese día no cambia", async () => {
    await applyPartialPayment();
    const before18 = await getResidentBalance(db, residentSession(), TODAY);
    const before31 = await getResidentBalance(db, residentSession(), "2026-12-31");

    // El 18 ya se liquidó: la corrección no puede regir ese día (servidor y trigger).
    await expect(recordIbcCorrection(db, admin(), ibcCorrection({ effectiveFrom: "2026-12-18" }), TODAY)).rejects.toThrow(
      new UserError("La corrección solo puede regir desde el 2026-12-19: no cambia lo ya liquidado.", "effectiveFrom"),
    );
    await expect(
      sql.exec(`insert into rate_corrections (id, kind, month, rate_pct, effective_from, reason, recorded_by)
        values (uuid(), 'ibc', '2026-12-01', 12, '2026-12-18', 'x', '${ADMIN}')`),
    ).rejects.toThrow(/último día ya liquidado/);
    // Un mes ya liquidado completo no admite correcciones.
    await expect(
      recordIbcCorrection(db, admin(), ibcCorrection({ month: "2026-11-01", effectiveFrom: "2026-11-30" }), TODAY),
    ).rejects.toThrow(/no admite correcciones/);

    await recordIbcCorrection(db, admin(), ibcCorrection(), TODAY);

    // Hasta el 18, igual; desde el 19, tasa 1,5 × 12 % = 18 % (antes 25 %): menos mora.
    expect(await getResidentBalance(db, residentSession(), TODAY)).toEqual(before18);
    const after31 = await getResidentBalance(db, residentSession(), "2026-12-31");
    expect(after31.capital).toBe(before31.capital);
    expect(after31.interest).toBeLessThan(before31.interest);
    // El IBC original sigue igual y la corrección es inmutable.
    expect(await rows(`select cast(rate_pct as char) as rate_pct from ibc_rates where month = '2026-12-01'`)).toEqual([{ rate_pct: "16.6667" }]);
    await expect(sql.exec(`update rate_corrections set rate_pct = 30`)).rejects.toThrow();
    await expect(sql.exec(`delete from rate_corrections`)).rejects.toThrow();

    const [audit] = await rows<{ action: string; project_id: string | null; actor_user_id: string; before: unknown; after: unknown }>(
      `select action, project_id, actor_user_id, \`before\`, \`after\` from audit_log where action = 'ibc_rate.correction_recorded'`,
    );
    expect(audit).toMatchObject({
      project_id: null,
      actor_user_id: ADMIN,
      before: { ratePct: FIXTURE_IBC, effectiveFrom: "2026-12-19" },
      after: { ratePct: "12", effectiveFrom: "2026-12-19", reason: "Error de digitación" },
    });
    const [dec] = (await listIbcMonths(db, TODAY)).filter((m) => m.month === "2026-12-01");
    expect(dec?.corrections).toEqual([{ effectiveFrom: "2026-12-19", ratePct: "12", reason: "Error de digitación" }]);
  });

  it("un pago aplicado después de la corrección la usa, y bloquea correcciones anteriores a su fecha", async () => {
    await recordIbcCorrection(db, admin(), ibcCorrection({ effectiveFrom: "2026-12-18" }), TODAY);
    await applyPartialPayment();
    await expect(recordIbcCorrection(db, admin(), ibcCorrection({ ratePct: "13", effectiveFrom: "2026-12-18" }), TODAY)).rejects.toThrow(
      /2026-12-19/,
    );
  });

  it("valida la corrección: vigencia dentro del mes, valor distinto del vigente y motivo", async () => {
    await expect(recordIbcCorrection(db, admin(), ibcCorrection({ effectiveFrom: "2027-01-02" }), TODAY)).rejects.toThrow(
      /dentro del mes/,
    );
    await expect(recordIbcCorrection(db, admin(), ibcCorrection({ ratePct: FIXTURE_IBC }), TODAY)).rejects.toThrow(/ya es el IBC vigente/);
    expect(ibcCorrectionSchema.safeParse({ month: "2026-12-01", ratePct: "12", effectiveFrom: "2026-12-19", reason: " " }).success).toBe(false);
    expect(ibcCorrectionSchema.safeParse({ month: "2026-12-01", ratePct: "12", effectiveFrom: "2026-02-30", reason: "Motivo" }).success).toBe(false);
  });
});

describe("días de vencimiento y gracia en uso", () => {
  const base = {
    minPartialPayment: "50.000",
    checkoutTtlMinutes: "30",
    checkoutReuseMarginMinutes: "10",
  };

  it("no se editan una vez usados (servidor y trigger)", async () => {
    await applyPartialPayment();
    expect(await rows(`select cast(kind as char) as kind, cast(used_until as char) as used_until from rate_usages where kind = 'fee_days'`)).toEqual([
      { kind: "fee_days", used_until: TODAY },
    ]);
    await expect(
      updateBillingSettings(db, admin(), billingSettingsSchema.parse({ ...base, feeDueDay: "2", feeGraceDay: "5" })),
    ).rejects.toThrow(/Registra una corrección/);
    await expect(sql.exec(`update projects set fee_grace_day = 6 where id = '${P1}'`)).rejects.toThrow(/registra una corrección/);
    expect(await getBillingSettings(db, admin())).toMatchObject({ feeDueDay: 1, feeGraceDay: 5, feeDaysUsedUntil: TODAY });
  });

  it("se corrigen hacia adelante desde un periodo posterior a lo liquidado, con bitácora", async () => {
    await applyPartialPayment();
    const correction = (effectiveFrom: string) =>
      feeDaysCorrectionSchema.parse({ dueDay: "1", graceDay: "10", effectiveFrom, reason: "Acta 15 de la asamblea" });

    await expect(recordFeeDaysCorrection(db, admin(), correction("2026-12"), TODAY)).rejects.toThrow(/2027-01/);
    await expect(
      sql.exec(`insert into fee_day_corrections (id, project_id, effective_from, due_day, grace_day, reason, recorded_by)
        values (uuid(), '${P1}', '2026-12-01', 1, 10, 'x', '${ADMIN}')`),
    ).rejects.toThrow(/último día ya liquidado/);
    await expect(recordFeeDaysCorrection(db, admin("contador"), correction("2027-01"), TODAY)).rejects.toThrow(ForbiddenError);

    const before = await getResidentBalance(db, residentSession(), "2026-12-31");
    await recordFeeDaysCorrection(db, admin(), correction("2027-01"), TODAY);

    // Diciembre no cambia; la cuota de enero no tiene mora hasta el día 10.
    expect(await getResidentBalance(db, residentSession(), "2026-12-31")).toEqual(before);
    await sql.exec(`insert into ibc_rates (month, rate_pct, recorded_by) values ('2027-01-01', ${FIXTURE_IBC}, '${ADMIN}');
      insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by)
      values (uuid(), '${P1}', '${"20000000-0000-4000-8000-000000000001"}', '2027-01-01', 'ordinary', 348000, 'Acta 12', '${ADMIN}')`);
    const jan = async (day: string) =>
      (await getResidentBalance(db, residentSession(), day)).fees.find((f) => f.period === "2027-01-01");
    expect(await jan("2027-01-08")).toMatchObject({ interest: 0, graceUntil: "2027-01-10" });
    expect((await jan("2027-01-11"))?.interest).toBeGreaterThan(0);

    expect(await getBillingSettings(db, admin())).toMatchObject({
      feeDueDay: 1,
      feeGraceDay: 5,
      feeDayCorrections: [{ effectiveFrom: "2027-01-01", dueDay: 1, graceDay: 10, reason: "Acta 15 de la asamblea" }],
    });
    const [audit] = await rows<{ before: unknown; after: unknown }>(
      `select \`before\`, \`after\` from audit_log where action = 'project.fee_days_correction_recorded'`,
    );
    expect(audit).toEqual({
      before: { feeDueDay: 1, feeGraceDay: 5, effectiveFrom: "2027-01-01" },
      after: expect.objectContaining({ feeDueDay: 1, feeGraceDay: 10, effectiveFrom: "2027-01-01", reason: "Acta 15 de la asamblea" }),
    });
    await expect(sql.exec(`delete from fee_day_corrections`)).rejects.toThrow();
  });

  it("sin pagos aplicados, los días se editan directamente", async () => {
    await updateBillingSettings(db, admin(), billingSettingsSchema.parse({ ...base, feeDueDay: "2", feeGraceDay: "6" }));
    expect(await getBillingSettings(db, admin())).toMatchObject({ feeDueDay: 2, feeGraceDay: 6, feeDaysUsedUntil: null });
  });
});
