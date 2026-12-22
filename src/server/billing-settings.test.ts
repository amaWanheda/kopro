import { describe, expect, it } from "vitest";

import { billingSettingsSchema, ibcRateSchema } from "@/lib/validation/billing";
import { ACTOR, sharedPanelDb, P1, P2, panelSession } from "@/test/panel";

import { getBillingSettings, listIbcMonths, recordIbcRate, updateBillingSettings } from "./billing-settings";
import { ForbiddenError } from "./session";

const panelDb = sharedPanelDb();

const settings = (input: Record<string, string>) =>
  billingSettingsSchema.parse({
    lateInterestRatePct: "25",
    feeDueDay: "1",
    feeGraceDay: "5",
    minPartialPayment: "",
    checkoutTtlMinutes: "30",
    checkoutReuseMarginMinutes: "10",
    ...input,
  });

describe("billingSettingsSchema", () => {
  it("lee porcentajes exactos con coma o punto y pesos con puntos de miles", () => {
    expect(settings({ lateInterestRatePct: "25,5", minPartialPayment: "50.000" })).toEqual({
      lateInterestRatePct: "25.5",
      feeDueDay: 1,
      feeGraceDay: 5,
      minPartialPayment: 50_000,
      checkoutTtlMinutes: 30,
      checkoutReuseMarginMinutes: 10,
    });
    expect(settings({ lateInterestRatePct: "0" }).lateInterestRatePct).toBe("0");
    expect(settings({ lateInterestRatePct: "100" }).lateInterestRatePct).toBe("100");
    expect(settings({}).minPartialPayment).toBeNull();
  });

  it.each([
    [{ lateInterestRatePct: "" }, "lateInterestRatePct"],
    [{ lateInterestRatePct: "100.5" }, "lateInterestRatePct"],
    [{ lateInterestRatePct: "25.12345" }, "lateInterestRatePct"],
    [{ lateInterestRatePct: "-1" }, "lateInterestRatePct"],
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
      lateInterestRatePct: "25",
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
  it("parte sin tasa (no se supone), con vencimiento el 1 y gracia hasta el 5", async () => {
    const { db } = await panelDb.fresh();
    expect(await getBillingSettings(db, panelSession("admin"))).toEqual({
      lateInterestRatePct: null,
      feeDueDay: 1,
      feeGraceDay: 5,
      minPartialPayment: null,
      checkoutTtlMinutes: 30,
      checkoutReuseMarginMinutes: 10,
      lateRateUsedUntil: null,
      lateRateCorrections: [],
      feeDaysUsedUntil: null,
      feeDayCorrections: [],
      // Sin IBC registrado no hay tope que mostrar.
      legalCap: null,
    });
  });

  it("admin la edita en su proyecto, con antes y después en la bitácora", async () => {
    const { db, audit } = await panelDb.fresh();
    await recordIbcRate(db, panelSession("admin"), ibcRateSchema.parse({ month: "2026-12", ratePct: "17.5" }), TODAY);
    const ibcEntries = (await audit()).length;
    await updateBillingSettings(db, panelSession("admin"), settings({ minPartialPayment: "50.000" }), TODAY);
    expect(await getBillingSettings(db, panelSession("admin"))).toMatchObject({ lateInterestRatePct: "25", minPartialPayment: 50_000 });
    expect(await getBillingSettings(db, panelSession("admin", P2))).toMatchObject({ lateInterestRatePct: null });
    expect((await audit()).slice(ibcEntries)).toEqual([
      expect.objectContaining({
        project_id: P1,
        action: "project.billing_updated",
        actor_user_id: ACTOR,
        before: { lateInterestRatePct: null, feeDueDay: 1, feeGraceDay: 5, minPartialPayment: null, checkoutTtlMinutes: 30, checkoutReuseMarginMinutes: 10 },
        after: { lateInterestRatePct: "25", feeDueDay: 1, feeGraceDay: 5, minPartialPayment: 50_000, checkoutTtlMinutes: 30, checkoutReuseMarginMinutes: 10 },
      }),
    ]);
    // Guardar lo mismo no deja otra entrada.
    await updateBillingSettings(db, panelSession("admin"), settings({ minPartialPayment: "50000", lateInterestRatePct: "25.0" }), TODAY);
    expect(await audit()).toHaveLength(ibcEntries + 1);
  });

  it.each(["consejo", "contador"] as const)("%s no la edita", async (role) => {
    const { db, audit } = await panelDb.fresh();
    await expect(updateBillingSettings(db, panelSession(role), settings({}))).rejects.toThrow(ForbiddenError);
    expect(await audit()).toEqual([]);
  });
});

describe("IBC mensual", () => {
  it("registra el IBC del mes, nacional: la bitácora va sin proyecto", async () => {
    const { db, audit } = await panelDb.fresh();
    await recordIbcRate(db, panelSession("admin"), ibcRateSchema.parse({ month: "2026-12", ratePct: "17.84" }), TODAY);
    expect(await audit()).toEqual([
      expect.objectContaining({ project_id: null, action: "ibc_rate.recorded", entity_id: "2026-12-01", after: { ratePct: "17.84" } }),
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
    expect(entries[1]).toMatchObject({ action: "ibc_rate.corrected", before: { ratePct: "17.84" }, after: { ratePct: "18" } });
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

  it("lista los últimos meses con el tope (1,5 × IBC) y marca los que faltan", async () => {
    const { db } = await panelDb.fresh();
    await recordIbcRate(db, panelSession("admin"), ibcRateSchema.parse({ month: "2026-11", ratePct: "17.5" }), TODAY);
    await recordIbcRate(db, panelSession("admin"), ibcRateSchema.parse({ month: "2020-01", ratePct: "18.77" }), TODAY);
    const months = await listIbcMonths(db, TODAY);
    expect(months[0]).toEqual({ month: "2026-12-01", ratePct: null, capPct: null, usedUntil: null, corrections: [] });
    expect(months[1]).toEqual({ month: "2026-11-01", ratePct: "17.5", capPct: "26.25", usedUntil: null, corrections: [] });
    expect(months).toHaveLength(13);
    expect(months.at(-1)).toEqual({ month: "2020-01-01", ratePct: "18.77", capPct: "28.155", usedUntil: null, corrections: [] });
  });
});

describe("tope legal de la tasa de mora (1,5 × IBC del mes vigente)", () => {
  /** Proyecto con IBC de diciembre de 19,51 %: el tope es 29,265 %. */
  async function withIbc(ratePct = "19.51") {
    const panel = await panelDb.fresh();
    await recordIbcRate(panel.db, panelSession("admin"), ibcRateSchema.parse({ month: "2026-12", ratePct }), TODAY);
    return panel;
  }
  const save = (db: Awaited<ReturnType<typeof panelDb.fresh>>["db"], input: Record<string, string>) =>
    updateBillingSettings(db, panelSession("admin"), settings(input), TODAY);

  // Bug: con IBC de 19,51 % se aceptaba una tasa mayor que 29,265 %.
  it.each(["29.266", "29.2651", "30", "100"])("rechaza %s, mayor que el tope", async (rate) => {
    const { db, audit } = await withIbc();
    const before = await audit();
    await expect(save(db, { lateInterestRatePct: rate })).rejects.toThrow(
      "La tasa supera el tope legal de este mes: 29,265 % (1,5 × IBC de 19,51 %).",
    );
    expect(await getBillingSettings(db, panelSession("admin"), TODAY)).toMatchObject({ lateInterestRatePct: null });
    expect(await audit()).toEqual(before);
  });

  it.each(["29.265", "25", "0"])("acepta %s, igual o menor que el tope", async (rate) => {
    const { db } = await withIbc();
    await save(db, { lateInterestRatePct: rate });
    expect(await getBillingSettings(db, panelSession("admin"), TODAY)).toMatchObject({ lateInterestRatePct: rate });
  });

  it("sin IBC del mes vigente no deja cambiar la tasa", async () => {
    const { db } = await panelDb.fresh();
    // El IBC de noviembre no sirve para diciembre.
    await recordIbcRate(db, panelSession("admin"), ibcRateSchema.parse({ month: "2026-11", ratePct: "19.51" }), TODAY);
    await expect(save(db, { lateInterestRatePct: "25" })).rejects.toThrow(/Registra primero el IBC certificado de este mes/);
  });

  it("registra en la bitácora la tasa antes y después", async () => {
    const { db, audit } = await withIbc();
    await save(db, { lateInterestRatePct: "25" });
    await save(db, { lateInterestRatePct: "29.265" });
    const changes = (await audit()).filter((e) => e.action === "project.billing_updated");
    expect(changes.map((e) => [e.before?.lateInterestRatePct, e.after?.lateInterestRatePct])).toEqual([
      [null, "25"],
      ["25", "29.265"],
    ]);
  });

  it("si luego baja el IBC, la tasa guardada no cambia, se avisa lo que se cobra y se pueden editar los demás parámetros", async () => {
    const { db } = await withIbc();
    await save(db, { lateInterestRatePct: "29" });
    // Se corrige el IBC de diciembre a 17,5 %: tope 26,25 %.
    await recordIbcRate(db, panelSession("admin"), ibcRateSchema.parse({ month: "2026-12", ratePct: "17.5" }), TODAY);
    expect(await getBillingSettings(db, panelSession("admin"), TODAY)).toMatchObject({
      lateInterestRatePct: "29",
      legalCap: { capPct: "26.25", rateAboveCap: true },
    });
    // Cambiar otro parámetro sin tocar la tasa no exige cumplir el tope nuevo.
    await save(db, { lateInterestRatePct: "29", minPartialPayment: "60.000" });
    expect(await getBillingSettings(db, panelSession("admin"), TODAY)).toMatchObject({
      lateInterestRatePct: "29",
      minPartialPayment: 60_000,
    });
  });

  it("informa el tope del mes aunque no haya aviso, y null si falta el IBC", async () => {
    const { db } = await withIbc();
    await save(db, { lateInterestRatePct: "25" });
    expect((await getBillingSettings(db, panelSession("admin"), TODAY)).legalCap).toEqual({
      capPct: "29.265",
      rateAboveCap: false,
    });
    expect((await getBillingSettings(db, panelSession("admin"), "2027-01-10")).legalCap).toBeNull();
  });
});
