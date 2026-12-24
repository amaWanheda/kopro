import { describe, expect, it } from "vitest";

import { billingSettingsSchema, ibcRateSchema } from "@/lib/validation/billing";
import { ACTOR, sharedPanelDb, P1, P2, panelSession } from "@/test/panel";

import { getBillingSettings, listIbcMonths, recordIbcRate, updateBillingSettings } from "./billing-settings";
import { ForbiddenError } from "./session";

const panelDb = sharedPanelDb();

const settings = (input: Record<string, string>) =>
  billingSettingsSchema.parse({
    feeDueDay: "1",
    feeGraceDay: "5",
    minPartialPayment: "",
    checkoutTtlMinutes: "30",
    checkoutReuseMarginMinutes: "10",
    ...input,
  });

describe("billingSettingsSchema", () => {
  it("lee días y pesos con puntos de miles", () => {
    expect(settings({ minPartialPayment: "50.000" })).toEqual({
      feeDueDay: 1,
      feeGraceDay: 5,
      minPartialPayment: 50_000,
      checkoutTtlMinutes: 30,
      checkoutReuseMarginMinutes: 10,
    });
    expect(settings({}).minPartialPayment).toBeNull();
  });

  it.each([
    [{ feeDueDay: "0" }, "feeDueDay"],
    [{ feeGraceDay: "29" }, "feeGraceDay"],
    [{ feeDueDay: "6", feeGraceDay: "5" }, "feeGraceDay"],
    [{ minPartialPayment: "50,5" }, "minPartialPayment"],
    [{ minPartialPayment: "0" }, "minPartialPayment"],
    [{ checkoutTtlMinutes: "4" }, "checkoutTtlMinutes"],
    [{ checkoutTtlMinutes: "1441" }, "checkoutTtlMinutes"],
    [{ checkoutTtlMinutes: "30,5" }, "checkoutTtlMinutes"],
    [{ checkoutReuseMarginMinutes: "-1" }, "checkoutReuseMarginMinutes"],
    [{ checkoutReuseMarginMinutes: "30" }, "checkoutReuseMarginMinutes"],
  ])("rechaza %j", (input, field) => {
    const result = billingSettingsSchema.safeParse({
      feeDueDay: "1",
      feeGraceDay: "5",
      minPartialPayment: "",
      checkoutTtlMinutes: "30",
      checkoutReuseMarginMinutes: "10",
      ...input,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual([field]);
  });
});

describe("ibcRateSchema", () => {
  it("convierte el mes al día 1 y el porcentaje a texto exacto", () => {
    expect(ibcRateSchema.parse({ month: "2026-12", ratePct: "17,84" })).toEqual({ month: "2026-12-01", ratePct: "17.84" });
    expect(ibcRateSchema.parse({ month: "2026-12", ratePct: "017.8400" }).ratePct).toBe("17.84");
    expect(ibcRateSchema.parse({ month: "2026-12", ratePct: "20.0" }).ratePct).toBe("20");
  });

  it.each([
    { month: "2026-13", ratePct: "17" },
    { month: "2026-12-01", ratePct: "17" },
    { month: "2026-12", ratePct: "0" },
    { month: "2026-12", ratePct: "abc" },
  ])("rechaza %j", (input) => {
    expect(ibcRateSchema.safeParse(input).success).toBe(false);
  });
});

const TODAY = "2026-12-18";

describe("parámetros de cobro del proyecto", () => {
  it("parte con vencimiento el 1 y gracia hasta el 5, y sin IBC no hay tasa (no se supone)", async () => {
    const { db } = await panelDb.fresh();
    expect(await getBillingSettings(db, panelSession("admin"), TODAY)).toEqual({
      feeDueDay: 1,
      feeGraceDay: 5,
      minPartialPayment: null,
      checkoutTtlMinutes: 30,
      checkoutReuseMarginMinutes: 10,
      feeDaysUsedUntil: null,
      feeDayCorrections: [],
      currentLateRate: null,
    });
  });

  it("admin la edita en su proyecto, con antes y después en la bitácora", async () => {
    const { db, audit } = await panelDb.fresh();
    await recordIbcRate(db, panelSession("admin"), ibcRateSchema.parse({ month: "2026-12", ratePct: "17.5" }), TODAY);
    const ibcEntries = (await audit()).length;
    await updateBillingSettings(db, panelSession("admin"), settings({ minPartialPayment: "50.000" }));
    expect(await getBillingSettings(db, panelSession("admin"))).toMatchObject({ minPartialPayment: 50_000 });
    expect(await getBillingSettings(db, panelSession("admin", P2))).toMatchObject({ minPartialPayment: null });
    expect((await audit()).slice(ibcEntries)).toEqual([
      expect.objectContaining({
        project_id: P1,
        action: "project.billing_updated",
        actor_user_id: ACTOR,
        before: { feeDueDay: 1, feeGraceDay: 5, minPartialPayment: null, checkoutTtlMinutes: 30, checkoutReuseMarginMinutes: 10 },
        after: { feeDueDay: 1, feeGraceDay: 5, minPartialPayment: 50_000, checkoutTtlMinutes: 30, checkoutReuseMarginMinutes: 10 },
      }),
    ]);
    // Guardar lo mismo no deja otra entrada.
    await updateBillingSettings(db, panelSession("admin"), settings({ minPartialPayment: "50000" }));
    expect(await audit()).toHaveLength(ibcEntries + 1);
  });

  it.each(["consejo", "contador"] as const)("%s no la edita", async (role) => {
    const { db, audit } = await panelDb.fresh();
    await expect(updateBillingSettings(db, panelSession(role), settings({}))).rejects.toThrow(ForbiddenError);
    expect(await audit()).toEqual([]);
  });
});

describe("IBC mensual", () => {
  it("registra el IBC del mes a mano, nacional: la bitácora va sin proyecto, con el origen y la tasa resultante", async () => {
    const { db, audit } = await panelDb.fresh();
    await recordIbcRate(db, panelSession("admin"), ibcRateSchema.parse({ month: "2026-12", ratePct: "17.84" }), TODAY);
    expect(await audit()).toEqual([
      expect.objectContaining({
        project_id: null,
        action: "ibc_rate.recorded",
        entity_id: "2026-12-01",
        actor_user_id: ACTOR,
        after: { ratePct: "17.84", source: "manual", lateRatePct: "26.76" },
      }),
    ]);
  });

  it("corregir guarda antes y después; repetir el mismo valor no deja entrada", async () => {
    const { db, audit } = await panelDb.fresh();
    const record = (ratePct: string) =>
      recordIbcRate(db, panelSession("superadmin"), ibcRateSchema.parse({ month: "2026-12", ratePct }), TODAY);
    await record("17.84");
    await record("17.8400");
    await record("18");
    const entries = await audit();
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({
      action: "ibc_rate.corrected",
      before: { ratePct: "17.84", source: "manual" },
      after: { ratePct: "18", source: "manual", lateRatePct: "27" },
    });
  });

  it("no admite meses más allá del siguiente", async () => {
    const { db } = await panelDb.fresh();
    await expect(
      recordIbcRate(db, panelSession("admin"), ibcRateSchema.parse({ month: "2027-02", ratePct: "17" }), TODAY),
    ).rejects.toThrow("hasta el mes siguiente");
    await recordIbcRate(db, panelSession("admin"), ibcRateSchema.parse({ month: "2027-01", ratePct: "17" }), TODAY);
  });

  it.each(["consejo", "contador"] as const)("%s no lo registra", async (role) => {
    const { db } = await panelDb.fresh();
    await expect(
      recordIbcRate(db, panelSession(role), ibcRateSchema.parse({ month: "2026-12", ratePct: "17" }), TODAY),
    ).rejects.toThrow(ForbiddenError);
  });

  it("lista los últimos meses con la tasa de mora (1,5 × IBC) y el origen, y marca los que faltan", async () => {
    const { db } = await panelDb.fresh();
    await recordIbcRate(db, panelSession("admin"), ibcRateSchema.parse({ month: "2026-11", ratePct: "17.5" }), TODAY);
    await recordIbcRate(db, panelSession("admin"), ibcRateSchema.parse({ month: "2020-01", ratePct: "18.77" }), TODAY);
    const months = await listIbcMonths(db, TODAY);
    const none = { source: null, resolution: null, fetchedAt: null };
    const manual = { source: "manual", resolution: null, fetchedAt: null };
    expect(months[0]).toEqual({ month: "2026-12-01", ratePct: null, lateRatePct: null, ...none, usedUntil: null, corrections: [] });
    expect(months[1]).toEqual({ month: "2026-11-01", ratePct: "17.5", lateRatePct: "26.25", ...manual, usedUntil: null, corrections: [] });
    expect(months).toHaveLength(13);
    // 1,5 × 18,77 = 28,155 → 28,16 (mitad hacia arriba).
    expect(months.at(-1)).toEqual({ month: "2020-01-01", ratePct: "18.77", lateRatePct: "28.16", ...manual, usedUntil: null, corrections: [] });
  });
});

describe("tasa de mora del mes (siempre 1,5 × IBC)", () => {
  it("diciembre de 2026 con IBC 19,51 %: la tasa vigente es 29,27 %", async () => {
    const { db } = await panelDb.fresh();
    await recordIbcRate(db, panelSession("admin"), ibcRateSchema.parse({ month: "2026-12", ratePct: "19.51" }), TODAY);
    expect((await getBillingSettings(db, panelSession("admin"), TODAY)).currentLateRate).toEqual({
      ibcPct: "19.51",
      ratePct: "29.27",
    });
  });

  it("sin el IBC del mes en curso no hay tasa: no se toma la del mes anterior", async () => {
    const { db } = await panelDb.fresh();
    await recordIbcRate(db, panelSession("admin"), ibcRateSchema.parse({ month: "2026-11", ratePct: "18.89" }), TODAY);
    expect((await getBillingSettings(db, panelSession("admin"), TODAY)).currentLateRate).toBeNull();
  });

  it("el formulario ya no recibe una tasa de mora del proyecto", () => {
    expect("lateInterestRatePct" in settings({ lateInterestRatePct: "25" })).toBe(false);
  });
});
