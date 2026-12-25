import { beforeEach, describe, expect, it } from "vitest";

import { extraFeeChoicesSchema, type CurrentFeeChoice } from "@/lib/current-fee";
import {
  extraordinaryFeeEditConfirmSchema,
  extraordinaryFeeEditSchema,
  feeFiltersSchema,
  feeGenerationConfirmSchema,
  feeGenerationSchema,
} from "@/lib/validation/fees";
import { createResidentSchema } from "@/lib/validation/resident";
import { ADMIN, L1, L2, L3, NOW, P1, P2, R2, residentSession, seedPaymentsFixture, TODAY, TOTAL } from "@/test/payments-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { EVENTS_SECRET, signedWompiEvent, wompiTransaction } from "@/test/wompi-webhook";

import { EXTRA_FEE_REQUIRED } from "./assignment-fees";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import {
  editExtraordinaryFee,
  generateFees,
  listFeeGroupItems,
  listFeeGroups,
  previewExtraordinaryFeeEdit,
  previewFeeGeneration,
} from "./fees";
import { updateLot } from "./lots";
import { IMPORT_FEE_CHOICE_REQUIRED, importResidentFile, reviewResidentFile, TEMPLATE_HEADERS } from "./resident-import";
import { createPaymentIntent } from "./payments/intents";
import { computeLotBalance, getResidentBalance } from "./payments/lot-fees";
import { handleWompiWebhook } from "./payments/webhook";
import { createResident, deleteResident, reactivateResident } from "./residents";
import { ForbiddenError } from "./session";

const shared = sharedTestDb();

/**
 * Hoy 18/12/2026. P1: L1 (Laura, ordinarias de oct a dic) y L4 (Marta) tienen
 * residente y reciben las extraordinarias; L2 no tiene residente. L7 está
 * disponible y se vende en las pruebas. L3 es de P2.
 */
const L4 = "20000000-0000-4000-8000-000000000004";
const L7 = "20000000-0000-4000-8000-000000000007";
const R3 = "30000000-0000-4000-8000-000000000003";
const SECRET = "s".repeat(32);
const NOTE = "Reparación de la vía de acceso principal del proyecto.";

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
const rows = async <T = Record<string, unknown>>(statement: string) => (await sql.query<T>(statement)).rows;
const count = async (statement: string) => Number((await rows<{ n: number }>(statement))[0]?.n);

/** Crea la extraordinaria (vista previa y confirmación) y devuelve el id de la definición de cada mes. */
async function createExtra(
  periods: string[],
  amount: string,
  note = NOTE,
  session = staff(),
  over: Record<string, string> = {},
): Promise<string[]> {
  const form = { periods, kind: "extraordinary", amount, note, assemblyReference: "", ...over };
  const preview = await previewFeeGeneration(db, session, feeGenerationSchema.parse(form), TODAY);
  await generateFees(db, session, feeGenerationConfirmSchema.parse({ ...form, expectedNewFees: preview.newFees }));
  const defs = await rows<{ id: string }>(
    `select id from extraordinary_fees where project_id = '${session.projectId}' and note = ${sql_(note)}
       and cast(period as char) in (${periods.map((p) => `'${p}-01'`).join(", ")}) order by period, created_at desc`,
  );
  return defs.slice(0, periods.length).map((d) => d.id);
}
const sql_ = (text: string) => `'${text.replaceAll("'", "''")}'`;

type ExtraRow = { lot_id: string; period: string; amount: number; extraordinary_fee_id: string };
const extrasOf = (lotId: string) =>
  rows<ExtraRow>(
    `select lot_id, cast(period as char) as period, amount, extraordinary_fee_id from fees
      where lot_id = '${lotId}' and kind = 'extraordinary' order by period, amount desc`,
  );

const editInput = (id: string, amount: string, note = NOTE) => extraordinaryFeeEditSchema.parse({ id, amount, note });
const editConfirm = (id: string, amount: string, expectedLots: number, note = NOTE) =>
  extraordinaryFeeEditConfirmSchema.parse({ id, amount, note, expectedLots });

/** Alta de un residente nuevo con L7 (u otro lote), eligiendo la ordinaria del mes y las extraordinarias. */
const sellL7 = (
  extraFees: Record<string, CurrentFeeChoice> | undefined,
  { now = NOW, cedula = "79000111", lotId = L7, currentFee = { option: "none" } as CurrentFeeChoice | undefined } = {},
) =>
  createResident(
    { db, session: staff(), secret: SECRET, now },
    createResidentSchema.parse({
      fullName: "Pablo Ríos",
      cedula,
      phone: "",
      email: "",
      consentDate: "2026-12-01",
      consentChannel: "paper",
      lots: [{ lotId, relation: "owner" }],
    }),
    currentFee,
    extraFees,
  );

async function pay(session: ReturnType<typeof residentSession>, reference: string, input: { mode: "total" } | { mode: "partial"; amount: number }, amount: number) {
  await createPaymentIntent(db, session, input, { today: TODAY, now: NOW, newReference: () => reference });
  const tx = wompiTransaction({ id: `tx-${reference}`, reference, amountInCents: amount * 100 });
  const status = await handleWompiWebhook(
    db,
    signedWompiEvent({ ...tx, status: "APPROVED" }, { timestamp: Math.floor(NOW.getTime() / 1000) }),
    null,
    { eventsSecret: EVENTS_SECRET, environment: "sandbox", getTransaction: async () => tx },
  );
  expect(status).toBe(200);
}
const marta = () =>
  residentSession({ residentId: R3, lotId: L4, userName: "Marta", sessionId: "50000000-0000-4000-8000-000000000003" });

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  await sql.exec(`
    insert into lots (id, project_id, block_number, lot_number, area_m2, location, status) values
      ('${L4}', '${P1}', '5', '1', 100, 'middle', 'sold'), ('${L7}', '${P1}', '5', '7', 100, 'middle', 'available');
    update lots set status = 'sold' where id = '${L1}';
    insert into residents (id, project_id, full_name, document_hash, document_last4) values
      ('${R3}', '${P1}', 'Marta Díaz', '${"c".repeat(64)}', '1111');
    insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P1}', '${L4}', '${R3}', 'owner');
  `);
});

describe("validación", () => {
  const form = { periods: ["2026-12"], kind: "extraordinary", amount: "100.000", note: NOTE, assemblyReference: "" };

  it.each([
    ["", "Escribe la nota"],
    ["   ", "Escribe la nota"],
    ["Muy corta", "al menos 10 caracteres"],
    ["x".repeat(501), "500 caracteres"],
  ])("la extraordinaria rechaza la nota %j", (note, message) => {
    const result = feeGenerationSchema.safeParse({ ...form, note });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({ path: ["note"], message: expect.stringContaining(message) });
    expect(extraordinaryFeeEditSchema.safeParse({ id: crypto.randomUUID(), amount: "1", note }).success).toBe(false);
  });

  it("la nota se guarda sin espacios sobrantes; la ordinaria no lleva nota; el acta es opcional", () => {
    expect(feeGenerationSchema.parse({ ...form, note: `  ${NOTE}  ` })).toMatchObject({ note: NOTE, assemblyReference: null });
    expect(feeGenerationSchema.parse({ ...form, kind: "ordinary", note: "x" })).toMatchObject({ note: null });
    expect(feeGenerationSchema.parse({ ...form, assemblyReference: " Acta 3 " }).assemblyReference).toBe("Acta 3");
    expect(feeGenerationSchema.parse({ ...form, assemblyReference: undefined }).assemblyReference).toBeNull();
  });
});

describe("crear", () => {
  it("una definición por mes con la misma nota; una cuota por lote vendido con residente, enlazada a la suya", async () => {
    const [dec, jan] = await createExtra(["2026-12", "2027-01"], "100.000");
    expect(
      await rows(
        `select cast(period as char) as period, amount, note, assembly_reference from extraordinary_fees order by period`,
      ),
    ).toEqual([
      { period: "2026-12-01", amount: 100_000, note: NOTE, assembly_reference: null },
      { period: "2027-01-01", amount: 100_000, note: NOTE, assembly_reference: null },
    ]);
    expect((await extrasOf(L1)).map((f) => [f.period, f.amount, f.extraordinary_fee_id])).toEqual([
      ["2026-12-01", 100_000, dec],
      ["2027-01-01", 100_000, jan],
    ]);
    expect(await count(`select count(*) as n from fees where lot_id = '${L4}' and kind = 'extraordinary'`)).toBe(2);
    expect(await count(`select count(*) as n from fees where lot_id in ('${L2}', '${L7}')`)).toBe(1);
    // La definición queda en audit_log con su nota.
    const audit = await rows<{ after: { note: string } }>(`select after from audit_log where action = 'extraordinary_fee.created'`);
    expect(audit.map((a) => a.after.note)).toEqual([NOTE, NOTE]);
  });

  it("dos extraordinarias del mismo mes y valor salen separadas, cada una con su nota", async () => {
    const [a] = await createExtra(["2026-12"], "100.000", "Pintura de la portería principal.");
    const [b] = await createExtra(["2026-12"], "100.000", "Cambio de luminarias del parque.");
    const { rows: groups, total } = await listFeeGroups(db, staff(), feeFiltersSchema.parse({ kind: "extraordinary" }), TODAY);
    expect(total).toBe(2);
    expect(groups.map((g) => [g.definitionId, g.note, g.amount, g.lots, g.editable]).sort()).toEqual(
      [
        [a, "Pintura de la portería principal.", 100_000, 2, true],
        [b, "Cambio de luminarias del parque.", 100_000, 2, true],
      ].sort(),
    );
    expect(new Set(groups.map((g) => g.id)).size).toBe(2);
    const items = await listFeeGroupItems(db, staff(), {
      period: "2026-12-01",
      kind: "extraordinary",
      amount: 100_000,
      definitionId: a ?? null,
    });
    expect(items.map((i) => `${i.blockNumber}-${i.lotNumber}`)).toEqual(["4-12", "5-1"]);
  });

  it("no genera mora y el residente ve la nota junto a la cuota", async () => {
    await createExtra(["2026-11"], "100.000");
    const balance = await computeLotBalance(db, { projectId: P1, lotId: L4 }, TODAY);
    expect(balance.fees).toMatchObject([{ period: "2026-11-01", kind: "extraordinary", capital: 100_000, interest: 0, note: NOTE }]);
    const portal = await getResidentBalance(db, marta(), TODAY);
    expect(portal.fees).toMatchObject([{ kind: "extraordinary", note: NOTE }]);
  });

  it("la nota se guarda como texto, sin interpretar HTML", async () => {
    const html = "<script>alert('x')</script> & <b>arreglo</b>";
    await createExtra(["2026-12"], "100.000", html);
    expect(await rows(`select note from extraordinary_fees`)).toEqual([{ note: html }]);
  });

  it("solo en el proyecto de la sesión", async () => {
    await sql.exec(`insert into residents (id, project_id, full_name, document_hash, document_last4) values
      ('30000000-0000-4000-8000-000000000009', '${P2}', 'Sofía', '${"e".repeat(64)}', '3333');
      insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P2}', '${L3}', '30000000-0000-4000-8000-000000000009', 'owner')`);
    await createExtra(["2026-12"], "100.000", NOTE, p2);
    expect(await rows(`select project_id from extraordinary_fees`)).toEqual([{ project_id: P2 }]);
    expect(await rows(`select lot_id from fees where kind = 'extraordinary'`)).toEqual([{ lot_id: L3 }]);
    expect((await listFeeGroups(db, staff(), feeFiltersSchema.parse({ kind: "extraordinary" }), TODAY)).total).toBe(0);
  });
});

describe("corregir", () => {
  const ADJUSTMENT_REASON = "Cambio de cuota extraordinaria de diciembre de 2026";
  const extraAdjustments = () =>
    rows<{ lot_id: string; amount: number; reason: string }>(
      `select lot_id, amount, reason from adjustments where extraordinary_fee_id is not null order by lot_id, created_at`,
    );

  it("al alza, sin pagos: un ajuste por lote; las cuotas no se tocan; el valor nuevo queda en la definición", async () => {
    const [dec = ""] = await createExtra(["2026-12"], "100.000");
    expect(await previewExtraordinaryFeeEdit(db, staff(), editInput(dec, "150.000"), NOW)).toEqual({
      definitionId: dec,
      period: "2026-12-01",
      previousAmount: 100_000,
      newAmount: 150_000,
      previousNote: NOTE,
      newNote: NOTE,
      lots: 2,
      paidLots: 0,
      totalDifference: 100_000,
      credit: 0,
    });
    expect(await extraAdjustments()).toEqual([]);

    expect(await editExtraordinaryFee(db, staff(), editConfirm(dec, "150.000", 2), NOW)).toEqual({
      adjusted: 2,
      totalDifference: 100_000,
      credit: 0,
    });
    expect(await extraAdjustments()).toEqual([
      { lot_id: L1, amount: 50_000, reason: ADJUSTMENT_REASON },
      { lot_id: L4, amount: 50_000, reason: ADJUSTMENT_REASON },
    ]);
    expect((await extrasOf(L4)).map((f) => f.amount)).toEqual([100_000]);
    expect(await rows(`select amount from extraordinary_fees where id = '${dec}'`)).toEqual([{ amount: 150_000 }]);
    // Sigue sin mora.
    const balance = await computeLotBalance(db, { projectId: P1, lotId: L4 }, TODAY);
    expect(balance.fees.map((f) => [f.capital, f.interest])).toEqual([[150_000, 0]]);
    const [group] = (await listFeeGroups(db, staff(), feeFiltersSchema.parse({ kind: "extraordinary" }), TODAY)).rows;
    expect(group).toMatchObject({ amount: 150_000, totalAmount: 300_000 });
    // audit_log con antes y después.
    const [entry] = await rows<{ before: unknown; after: unknown }>(
      `select \`before\`, \`after\` from audit_log where action = 'extraordinary_fee.updated'`,
    );
    expect(entry).toEqual({
      before: { period: "2026-12-01", amount: 100_000, note: NOTE },
      after: { period: "2026-12-01", amount: 150_000, note: NOTE, lots: 2, adjustedLots: 2, totalDifference: 100_000, credit: 0 },
    });
  });

  it("al alza con un lote pagado y otro con abono: les queda saldo pendiente por la diferencia", async () => {
    const [dec = ""] = await createExtra(["2026-12"], "100.000");
    await pay(residentSession(), "KP-1", { mode: "total" }, TOTAL + 100_000);
    await pay(marta(), "KP-2", { mode: "partial", amount: 60_000 }, 60_000);
    expect(await previewExtraordinaryFeeEdit(db, staff(), editInput(dec, "150.000"), NOW)).toMatchObject({
      paidLots: 1,
      credit: 0,
    });
    await editExtraordinaryFee(db, staff(), editConfirm(dec, "150.000", 2), NOW);
    const laura = await computeLotBalance(db, { projectId: P1, lotId: L1 }, TODAY);
    expect(laura.fees.map((f) => [f.kind, f.capital, f.interest])).toEqual([["extraordinary", 50_000, 0]]);
    const l4 = await computeLotBalance(db, { projectId: P1, lotId: L4 }, TODAY);
    expect(l4.fees.map((f) => f.capital)).toEqual([90_000]);
  });

  it("a la baja: el pagado queda con saldo a favor y alerta; el abono que sobra, también; el sin pagar debe menos", async () => {
    const [dec = ""] = await createExtra(["2026-12"], "100.000");
    await pay(residentSession(), "KP-1", { mode: "total" }, TOTAL + 100_000);
    await pay(marta(), "KP-2", { mode: "partial", amount: 60_000 }, 60_000);
    await sellL7({ [dec]: { option: "full" } });
    expect(await previewExtraordinaryFeeEdit(db, staff(), editInput(dec, "50.000"), NOW)).toMatchObject({
      lots: 3,
      paidLots: 1,
      totalDifference: -150_000,
      // Laura pagó 100.000 (sobran 50.000); Marta abonó 60.000 (sobran 10.000).
      credit: 60_000,
    });
    expect(await editExtraordinaryFee(db, staff(), editConfirm(dec, "50.000", 3), NOW)).toMatchObject({ adjusted: 3, credit: 60_000 });
    expect(await rows(`select lot_id, amount from lot_credits where adjustment_id is not null order by lot_id`)).toEqual([
      { lot_id: L1, amount: 50_000 },
      { lot_id: L4, amount: 10_000 },
    ]);
    expect(await count(`select count(*) as n from payment_alerts where kind = 'credit' and adjustment_id is not null`)).toBe(2);
    expect((await computeLotBalance(db, { projectId: P1, lotId: L7 }, TODAY)).fees.map((f) => [f.kind, f.capital])).toEqual([
      ["extraordinary", 50_000],
    ]);
  });

  it("las proporcionales y manuales se escalan en la misma proporción", async () => {
    const [dec = ""] = await createExtra(["2026-12"], "100.000");
    await sellL7({ [dec]: { option: "proportional" } });
    const L8 = "20000000-0000-4000-8000-000000000008";
    await sql.exec(`insert into lots (id, project_id, block_number, lot_number, area_m2, location) values ('${L8}', '${P1}', '5', '8', 100, 'middle')`);
    await sellL7({ [dec]: { option: "manual", amount: 30_000 } }, { lotId: L8, cedula: "79000222" });
    await editExtraordinaryFee(db, staff(), editConfirm(dec, "150.000", 4), NOW);
    // 45.161 × 1,5 = 67.741,5 → 67.742: +22.581. 30.000 × 1,5 = 45.000: +15.000.
    expect(await rows(`select lot_id, amount from adjustments where lot_id in ('${L7}', '${L8}') order by lot_id`)).toEqual([
      { lot_id: L7, amount: 22_581 },
      { lot_id: L8, amount: 15_000 },
    ]);
  });

  it("solo la nota: la guarda, no crea ajustes y queda en audit_log con antes y después", async () => {
    const [dec = ""] = await createExtra(["2026-12"], "100.000");
    const note = "Reparación de la vía de acceso y de las cunetas.";
    expect(await previewExtraordinaryFeeEdit(db, staff(), editInput(dec, "100.000", note), NOW)).toMatchObject({
      previousNote: NOTE,
      newNote: note,
      totalDifference: 0,
      credit: 0,
    });
    expect(await editExtraordinaryFee(db, staff(), editConfirm(dec, "100.000", 2, note), NOW)).toEqual({
      adjusted: 0,
      totalDifference: 0,
      credit: 0,
    });
    expect(await count(`select count(*) as n from adjustments`)).toBe(0);
    expect(await rows(`select note, amount from extraordinary_fees`)).toEqual([{ note, amount: 100_000 }]);
    const [entry] = await rows<{ before: unknown; after: { note: string } }>(
      `select \`before\`, \`after\` from audit_log where action = 'extraordinary_fee.updated'`,
    );
    expect(entry?.before).toEqual({ period: "2026-12-01", amount: 100_000, note: NOTE });
    expect(entry?.after.note).toBe(note);
    expect((await getResidentBalance(db, marta(), TODAY)).fees[0]?.note).toBe(note);
  });

  it("también corrige la nota y el valor a la vez", async () => {
    const [dec = ""] = await createExtra(["2026-12"], "100.000");
    await editExtraordinaryFee(db, staff(), editConfirm(dec, "120.000", 2, "Nota corregida con el nuevo valor."), NOW);
    expect(await rows(`select note, amount from extraordinary_fees`)).toEqual([
      { note: "Nota corregida con el nuevo valor.", amount: 120_000 },
    ]);
    expect(await count(`select count(*) as n from adjustments where extraordinary_fee_id = '${dec}'`)).toBe(2);
  });

  it("rechaza sin cambios, mes pasado y lotes que cambiaron desde la vista previa", async () => {
    const [dec = "", nov = ""] = [...(await createExtra(["2026-12"], "100.000")), ...(await createExtra(["2026-11"], "100.000"))];
    await expect(previewExtraordinaryFeeEdit(db, staff(), editInput(dec, "100.000"), NOW)).rejects.toThrow(/no hay cambios/i);
    const past = "Noviembre de 2026 ya pasó: solo se puede corregir la cuota del mes en curso y de los futuros.";
    await expect(previewExtraordinaryFeeEdit(db, staff(), editInput(nov, "150.000"), NOW)).rejects.toThrow(past);
    await expect(editExtraordinaryFee(db, staff(), editConfirm(nov, "150.000", 2), NOW)).rejects.toThrow(past);
    await expect(editExtraordinaryFee(db, staff(), editConfirm(dec, "150.000", 1), NOW)).rejects.toThrow(/cambiaron desde la vista previa/);
    expect(await count(`select count(*) as n from adjustments`)).toBe(0);
    const groups = (await listFeeGroups(db, staff(), feeFiltersSchema.parse({ kind: "extraordinary" }), TODAY)).rows;
    expect(groups.map((g) => [g.period, g.editable])).toEqual([
      ["2026-12-01", true],
      ["2026-11-01", false],
    ]);
  });

  it.each(["consejo", "contador"] as const)("%s no puede corregir", async (role) => {
    const [dec = ""] = await createExtra(["2026-12"], "100.000");
    await expect(previewExtraordinaryFeeEdit(db, staff(role), editInput(dec, "150.000"), NOW)).rejects.toThrow(ForbiddenError);
    await expect(editExtraordinaryFee(db, staff(role), editConfirm(dec, "150.000", 2), NOW)).rejects.toThrow(ForbiddenError);
    expect(await count(`select count(*) as n from adjustments`)).toBe(0);
  });

  it("superadmin puede corregir; otro proyecto no ve la definición", async () => {
    const [dec = ""] = await createExtra(["2026-12"], "100.000");
    await expect(previewExtraordinaryFeeEdit(db, p2, editInput(dec, "150.000"), NOW)).rejects.toThrow(/no existe en este proyecto/);
    await expect(editExtraordinaryFee(db, p2, editConfirm(dec, "150.000", 2), NOW)).rejects.toThrow(/no existe en este proyecto/);
    expect(await editExtraordinaryFee(db, staff("superadmin"), editConfirm(dec, "150.000", 2), NOW)).toMatchObject({ adjusted: 2 });
  });
});

describe("lote que pasa a vendido", () => {
  /** Diciembre (en curso): A $100.000 y B $60.000. Enero (futuro): C $80.000. Noviembre (pasado): D $50.000. */
  async function seedMonths() {
    const [a = ""] = await createExtra(["2026-12"], "100.000", "Cuota A: vía de acceso principal.");
    const [b = ""] = await createExtra(["2026-12"], "60.000", "Cuota B: pintura de la portería.");
    const [c = ""] = await createExtra(["2027-01"], "80.000", "Cuota C: cerramiento del lote.");
    const [d = ""] = await createExtra(["2026-11"], "50.000", "Cuota D: limpieza de canales.");
    return { a, b, c, d };
  }
  const amounts = async (lotId = L7) => (await extrasOf(lotId)).map((f) => [f.period, f.amount]);

  it.each([
    [{ option: "full" } as const, 100_000],
    // 100.000 × 14 / 31 días (del 18 al 31, incluido el de la venta) = 45.161,29.
    [{ option: "proportional" } as const, 45_161],
    [{ option: "manual", amount: 30_000 } as const, 30_000],
    [{ option: "none" } as const, null],
  ])("mes en curso %j; futuras completas; anteriores no", async (choice, expected) => {
    const { a, b } = await seedMonths();
    await sellL7({ [a]: choice, [b]: { option: "full" } });
    // Del mes en curso, de mayor a menor valor (así las ordena `extrasOf`).
    const december = [expected, 60_000].filter((n) => n !== null).sort((x, y) => y - x);
    expect(await amounts()).toEqual([...december.map((n) => ["2026-12-01", n]), ["2027-01-01", 80_000]]);
    // La ordinaria sigue su propia elección (aquí, ninguna) y nada de noviembre.
    expect(await count(`select count(*) as n from fees where lot_id = '${L7}' and period < '2026-12-01'`)).toBe(0);
  });

  it("dos extraordinarias del mes con elecciones distintas", async () => {
    const { a, b } = await seedMonths();
    await sellL7({ [a]: { option: "manual", amount: 25_000 }, [b]: { option: "proportional" } });
    // 60.000 × 14 / 31 = 27.096,77 → 27.097.
    expect(await amounts()).toEqual([
      ["2026-12-01", 27_097],
      ["2026-12-01", 25_000],
      ["2027-01-01", 80_000],
    ]);
    const [summary] = await rows<{ after: { extraordinary: unknown } }>(
      `select after from audit_log where action = 'lot.assignment_fees' and entity_id = '${L7}'`,
    );
    expect(summary?.after.extraordinary).toMatchObject({ currentMonth: expect.arrayContaining([expect.objectContaining({ id: a, option: "manual", amount: 25_000 })]) });
  });

  it("proporcional en febrero (28 días) vendiendo el último día, y el 31 de diciembre", async () => {
    const [feb = ""] = await createExtra(["2027-02"], "100.000");
    await sellL7({ [feb]: { option: "proportional" } }, { now: new Date("2027-02-28T15:00:00Z") });
    // 100.000 × 1 / 28 = 3.571,43. Los meses de 2026 ya pasaron: no se crean.
    expect(await amounts()).toEqual([["2027-02-01", 3_571]]);

    const L8 = "20000000-0000-4000-8000-000000000008";
    await sql.exec(`insert into lots (id, project_id, block_number, lot_number, area_m2, location) values ('${L8}', '${P1}', '5', '8', 100, 'middle')`);
    const [dec = ""] = await createExtra(["2026-12"], "100.000", "Otra cuota de diciembre del proyecto.");
    await sellL7({ [dec]: { option: "proportional" } }, { now: new Date("2026-12-31T15:00:00Z"), lotId: L8, cedula: "79000222" });
    // 100.000 × 1 / 31 = 3.225,81.
    expect((await amounts(L8))[0]).toEqual(["2026-12-01", 3_226]);
  });

  it("sin elección del mes en curso no guarda nada; un monto manual mayor que la cuota se rechaza", async () => {
    const { a, b } = await seedMonths();
    await expect(sellL7({ [a]: { option: "full" } })).rejects.toThrow(EXTRA_FEE_REQUIRED);
    await expect(sellL7(undefined)).rejects.toThrow(EXTRA_FEE_REQUIRED);
    await expect(sellL7({ [a]: { option: "manual", amount: 100_001 }, [b]: { option: "full" } })).rejects.toThrow(
      "no puede superar la cuota completa ($100.000)",
    );
    expect(await count(`select count(*) as n from fees where lot_id = '${L7}'`)).toBe(0);
    expect(await rows(`select status from lots where id = '${L7}'`)).toEqual([{ status: "available" }]);
  });

  it("reventa: lo que ya tiene no se duplica ni se pregunta", async () => {
    const { a, b } = await seedMonths();
    await sellL7({ [a]: { option: "full" }, [b]: { option: "none" } });
    const [first] = await rows<{ id: string }>(`select resident_id as id from lot_residents where lot_id = '${L7}'`);
    await deleteResident({ db, session: staff(), now: NOW }, first?.id ?? "");
    // A ya la tiene: no se pregunta. B no la tiene (eligió ninguna): sí.
    await expect(sellL7({}, { cedula: "79000333" })).rejects.toThrow(EXTRA_FEE_REQUIRED);
    await sellL7({ [b]: { option: "full" } }, { cedula: "79000333" });
    expect(await amounts()).toEqual([
      ["2026-12-01", 100_000],
      ["2026-12-01", 60_000],
      ["2027-01-01", 80_000],
    ]);
  });

  it("muestra a la administración las extraordinarias del mes con su nota y su valor", async () => {
    const { a, b } = await seedMonths();
    const { currentMonthFees } = await import("./assignment-fees");
    const current = await currentMonthFees(db, P1, TODAY);
    expect(current.extraordinary.map((e) => [e.id, e.amount, e.note]).sort()).toEqual(
      [
        [a, 100_000, "Cuota A: vía de acceso principal."],
        [b, 60_000, "Cuota B: pintura de la portería."],
      ].sort(),
    );
    expect(current.ordinary).toMatchObject({ period: "2026-12-01", amount: 348_000 });
  });

  it("desde Lotes: el lote pasa a vendido con un residente existente", async () => {
    const { a, b } = await seedMonths();
    await updateLot(
      db,
      staff(),
      L7,
      { blockNumber: "5", lotNumber: "7", areaM2: "100", location: "middle", status: "sold" },
      {
        resident: { residentMode: "existing", residentId: R2, relation: "owner" },
        currentFee: { option: "none" },
        extraFees: { [a]: { option: "proportional" }, [b]: { option: "none" } },
        now: NOW,
      },
    );
    expect(await amounts()).toEqual([
      ["2026-12-01", 45_161],
      ["2027-01-01", 80_000],
    ]);
  });

  it("al reactivar un residente", async () => {
    const { a, b } = await seedMonths();
    await sql.exec(`update residents set deleted_at = utc_timestamp(3), deleted_by = '${ADMIN}' where id = '${R2}'`);
    await expect(
      reactivateResident({ db, session: staff(), now: NOW }, R2, [{ lotId: L7, relation: "owner" }], { option: "none" }),
    ).rejects.toThrow(EXTRA_FEE_REQUIRED);
    await reactivateResident({ db, session: staff(), now: NOW }, R2, [{ lotId: L7, relation: "owner" }], { option: "none" }, {
      [a]: { option: "full" },
      [b]: { option: "manual", amount: 10_000 },
    });
    expect(await amounts()).toEqual([
      ["2026-12-01", 100_000],
      ["2026-12-01", 10_000],
      ["2027-01-01", 80_000],
    ]);
  });
});

describe("importación de residentes", () => {
  const csv = (text: string) => new TextEncoder().encode(text);
  const deps = () => ({ db, session: staff(), secret: SECRET, now: NOW });

  async function seedDecember() {
    const [a = ""] = await createExtra(["2026-12"], "100.000", "Cuota A: vía de acceso principal.");
    const [b = ""] = await createExtra(["2026-12"], "60.000", "Cuota B: pintura de la portería.");
    await createExtra(["2027-01"], "80.000", "Cuota C: cerramiento del lote.");
    return { a, b };
  }

  it("la plantilla trae la columna opcional", () => {
    expect(TEMPLATE_HEADERS).toContain("cuota_extraordinaria_mes_actual");
  });

  it("con la columna: se aplica a todas las extraordinarias del mes; las futuras, completas", async () => {
    await seedDecember();
    const file = csv("nombre;cedula;manzana;lote;cuota_mes_actual;cuota_extraordinaria_mes_actual\nPablo Ríos;79000111;5;7;ninguna;proporcional\n");
    const review = await reviewResidentFile(deps(), file);
    expect(review.errors).toEqual([]);
    expect(review.currentExtraFees.map((e) => e.pendingLots)).toEqual([0, 0]);
    expect(review.currentExtraFees.map((e) => e.note).sort()).toEqual([
      "Cuota A: vía de acceso principal.",
      "Cuota B: pintura de la portería.",
    ]);
    await importResidentFile(deps(), file, { residents: 1, lots: 1, feesToken: review.feesToken });
    expect((await extrasOf(L7)).map((f) => [f.period, f.amount])).toEqual([
      ["2026-12-01", 45_161],
      ["2026-12-01", 27_097],
      ["2027-01-01", 80_000],
    ]);
  });

  it("sin la columna (o vacía): queda sin decidir y hay que elegir cada una en la pantalla; las futuras, completas", async () => {
    const { a, b } = await seedDecember();
    const file = csv("nombre;cedula;manzana;lote;cuota_mes_actual\nPablo Ríos;79000111;5;7;ninguna\n");
    const review = await reviewResidentFile(deps(), file);
    expect(review.errors).toEqual([]);
    expect(review.currentExtraFees.map((e) => e.pendingLots)).toEqual([1, 1]);
    const counts = { residents: 1, lots: 1, feesToken: review.feesToken };
    await expect(importResidentFile(deps(), file, counts)).rejects.toThrow(IMPORT_FEE_CHOICE_REQUIRED);
    expect(await extrasOf(L7)).toEqual([]);
    await importResidentFile(deps(), file, counts, { extraordinary: { [a]: { option: "none" }, [b]: { option: "full" } } });
    expect((await extrasOf(L7)).map((f) => [f.period, f.amount])).toEqual([
      ["2026-12-01", 60_000],
      ["2027-01-01", 80_000],
    ]);
  });

  it("un monto manual no puede superar la menor del mes; un texto inválido se rechaza", async () => {
    await seedDecember();
    const row = (value: string) =>
      csv(`nombre;cedula;manzana;lote;cuota_mes_actual;cuota_extraordinaria_mes_actual\nPablo Ríos;79000111;5;7;ninguna;${value}\n`);
    expect((await reviewResidentFile(deps(), row("70.000"))).errors).toEqual([
      { row: 2, message: expect.stringContaining("no puede superar la completa ($60.000, la menor del mes)") },
    ]);
    expect((await reviewResidentFile(deps(), row("varias"))).errors).toEqual([
      { row: 2, message: expect.stringContaining("«cuota_extraordinaria_mes_actual»") },
    ]);
    const { feesToken } = await reviewResidentFile(deps(), row("50.000"));
    await importResidentFile(deps(), row("50.000"), { residents: 1, lots: 1, feesToken });
    expect((await extrasOf(L7)).map((f) => f.amount)).toEqual([50_000, 50_000, 80_000]);
  });
});

describe("campos del formulario", () => {
  it("lee una elección por cada extraordinaria del mes", () => {
    const a = "70000000-0000-4000-8000-000000000001";
    const b = "70000000-0000-4000-8000-000000000002";
    expect(
      extraFeeChoicesSchema.parse({
        fullName: "x",
        [`extraFeeOption.${a}`]: "manual",
        [`extraFeeAmount.${a}`]: "12.000",
        [`extraFeeOption.${b}`]: "proportional",
        [`extraFeeAmount.${b}`]: "",
      }),
    ).toEqual({ [a]: { option: "manual", amount: 12_000 }, [b]: { option: "proportional" } });
    expect(extraFeeChoicesSchema.parse({})).toEqual({});
    const bad = extraFeeChoicesSchema.safeParse({ [`extraFeeOption.${a}`]: "manual", [`extraFeeAmount.${a}`]: "0" });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]?.path).toEqual([`extraFeeAmount.${a}`]);
  });
});

describe("concurrencia con una venta", () => {
  /** Arranca las operaciones con el proyecto bloqueado y las suelta a la vez cuando todas esperan. */
  async function race(operations: (() => Promise<unknown>)[]): Promise<PromiseSettledResult<unknown>[]> {
    const lock = await sql.hold(`select id from projects where id = '${P1}' for update`);
    const running = Promise.allSettled(operations.map((operation) => operation()));
    try {
      await lock.waitForWaiters(operations.length);
    } finally {
      await lock.release();
    }
    return running;
  }

  it("crear una extraordinaria futura mientras se vende un lote: ningún lote vendido queda sin ella", async () => {
    const form = { periods: ["2027-01"], kind: "extraordinary", amount: "80.000", note: NOTE, assemblyReference: "" };
    const preview = await previewFeeGeneration(db, staff(), feeGenerationSchema.parse(form), TODAY);
    await race([
      () => generateFees(db, staff(), feeGenerationConfirmSchema.parse({ ...form, expectedNewFees: preview.newFees })),
      () => sellL7({}),
    ]);
    const defs = await count(`select count(*) as n from extraordinary_fees`);
    const withResident = await count(`select count(*) as n from lot_residents where project_id = '${P1}'`);
    const fees = await count(`select count(*) as n from fees where kind = 'extraordinary'`);
    // O se creó para todos los lotes con residente (L7 incluido) o no se creó (la vista previa cambió).
    expect(fees).toBe(defs === 0 ? 0 : withResident);
    expect(withResident).toBe(3);
  });

  it("corregir el valor mientras se vende un lote: el lote nunca queda con el valor antiguo", async () => {
    const [dec = ""] = await createExtra(["2026-12"], "100.000");
    await race([() => editExtraordinaryFee(db, staff(), editConfirm(dec, "150.000", 2), NOW), () => sellL7({ [dec]: { option: "full" } })]);
    const [def] = await rows<{ amount: number }>(`select amount from extraordinary_fees where id = '${dec}'`);
    const l7 = await computeLotBalance(db, { projectId: P1, lotId: L7 }, TODAY);
    expect(l7.fees.map((f) => f.capital)).toEqual([def?.amount]);
  });
});
