import { beforeEach, describe, expect, it } from "vitest";

import {
  feeFiltersSchema,
  feeGenerationConfirmSchema,
  feeGenerationSchema,
  fineSchema,
} from "@/lib/validation/fees";
import { ADMIN, L1, L2, L3, P1, P2, R2, seedPaymentsFixture, TODAY } from "@/test/payments-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";

import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import {
  generateFees,
  listFeeGroupItems,
  listFeeGroups,
  listFeeGenerationOptions,
  listFeePeriods,
  previewFeeGeneration,
  recordFine,
} from "./fees";
import { computeLotBalance } from "./payments/lot-fees";
import { ForbiddenError } from "./session";

const shared = sharedTestDb();

let sql: TestSql;
let db: Db;

/**
 * P1: L1 (Laura; ya tiene oct, nov y dic), L4 (residente R3, sin cuotas) y L5
 * (disponible, pero con Pedro asignado) reciben cuota. L2 no tiene residente y
 * el de L6 está dado de baja: no reciben. P2: L3 con su residente R5.
 */
const L4 = "20000000-0000-4000-8000-000000000004";
const L5 = "20000000-0000-4000-8000-000000000005";
const L6 = "20000000-0000-4000-8000-000000000006";
const R3 = "30000000-0000-4000-8000-000000000003";
const R4 = "30000000-0000-4000-8000-000000000004";
const R5 = "30000000-0000-4000-8000-000000000005";

const staff = (role: ProjectSession["role"] = "admin", over: Partial<ProjectSession> = {}): ProjectSession => ({
  authUserId: ADMIN,
  userName: "Ana",
  role,
  projectId: P1,
  projectName: "Proyecto A",
  ...over,
});
const p2 = staff("admin", { projectId: P2, projectName: "Proyecto B" });
const EXTRA_NOTE = "Reparación de la vía de acceso principal.";
/** Enero a marzo de 2027: tres meses sin cuota ordinaria (el fixture ya tiene septiembre a diciembre de 2026). */
const form = {
  periods: ["2027-01", "2027-02", "2027-03"],
  kind: "ordinary",
  amount: "348.000",
  assemblyReference: "Acta 12 de 2026",
};
type Over = Record<string, string | string[]>;
const input = (over: Over = {}) => feeGenerationSchema.parse({ ...form, ...over });
const confirm = (expectedNewFees: number, over: Over = {}) =>
  feeGenerationConfirmSchema.parse({ ...form, ...over, expectedNewFees });
const rows = async <T = Record<string, unknown>>(statement: string) => (await sql.query<T>(statement)).rows;
const countFees = async (where: string) =>
  (await rows<{ n: number }>(`select count(*) as n from fees where ${where}`))[0]?.n;

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  await sql.exec(`
    insert into lots (id, project_id, block_number, lot_number, area_m2, location, status) values
      ('${L4}', '${P1}', '5', '1', 100, 'middle', 'sold'), ('${L5}', '${P1}', '5', '2', 100, 'middle', 'available'),
      ('${L6}', '${P1}', '5', '3', 100, 'middle', 'sold');
    update lots set status = 'sold' where id in ('${L1}', '${L2}', '${L3}');
    insert into residents (id, project_id, full_name, document_hash, document_last4, deleted_at, deleted_by) values
      ('${R3}', '${P1}', 'Marta Díaz', '${"c".repeat(64)}', '1111', null, null),
      ('${R4}', '${P1}', 'Jorge Peña', '${"d".repeat(64)}', '2222', utc_timestamp(3), '${ADMIN}'),
      ('${R5}', '${P2}', 'Sofía Ríos', '${"e".repeat(64)}', '3333', null, null);
    insert into lot_residents (project_id, lot_id, resident_id, relation) values
      ('${P1}', '${L4}', '${R3}', 'owner'), ('${P1}', '${L5}', '${R2}', 'tenant'),
      ('${P1}', '${L6}', '${R4}', 'owner'), ('${P2}', '${L3}', '${R5}', 'owner');
  `);
});

describe("validación del formulario", () => {
  it("guarda los meses como su primer día, en orden, y el valor como entero", () => {
    expect(input()).toEqual({
      periods: ["2027-01-01", "2027-02-01", "2027-03-01"],
      kind: "ordinary",
      amount: 348_000,
      assemblyReference: "Acta 12 de 2026",
      note: null,
    });
    expect(input({ amount: "348000" }).amount).toBe(348_000);
    // El acta es opcional: vacía queda en null.
    expect(input({ assemblyReference: "  " }).assemblyReference).toBeNull();
    // No tienen que ser seguidos y se ordenan.
    expect(input({ periods: ["2027-03", "2026-11"] }).periods).toEqual(["2026-11-01", "2027-03-01"]);
  });

  it.each([
    ["kind", "multa"],
    ["amount", "0"],
    ["amount", "-1"],
    ["amount", "348.000,50"],
    ["amount", "348,5"],
    ["amount", ""],
    ["assemblyReference", "Ac"],
  ])("rechaza %s = %j", (field, value) => {
    const result = feeGenerationSchema.safeParse({ ...form, [field]: value });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual([field]);
  });

  it.each([
    [[], "Elige al menos un mes."],
    [undefined, "Elige al menos un mes."],
    [["2026-13"], "Elige un mes válido."],
    [["2026-12-01"], "Elige un mes válido."],
    [["2026-12", "2026-12"], "Hay un mes repetido."],
  ])("rechaza los meses %j", (periods, message) => {
    const result = feeGenerationSchema.safeParse({ ...form, periods });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]).toMatchObject({ path: expect.arrayContaining(["periods"]), message });
    // También en la confirmación.
    expect(feeGenerationConfirmSchema.safeParse({ ...form, periods, expectedNewFees: 0 }).success).toBe(false);
  });

  it("acepta hasta 24 meses y rechaza 25", () => {
    const months = (n: number) => Array.from({ length: n }, (_, i) => `${2026 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`);
    expect(input({ periods: months(24) }).periods).toHaveLength(24);
    const result = feeGenerationSchema.safeParse({ ...form, periods: months(25) });
    expect(result.error?.issues).toMatchObject([{ path: ["periods"], message: "Elige como máximo 24 meses." }]);
  });

  it("los filtros inválidos de la URL se ignoran", () => {
    expect(feeFiltersSchema.parse({ period: "2026-12", kind: "extraordinary", page: "2" })).toEqual({
      from: "2026-12-01",
      to: "2026-12-01",
      kind: "extraordinary",
      page: 2,
    });
    expect(feeFiltersSchema.parse({ period: "x", from: "2026-13", to: "", kind: "y", page: "-3" })).toEqual({ page: 1 });
  });

  it("rango de meses: ambos extremos opcionales; al revés, se ordena", () => {
    expect(feeFiltersSchema.parse({ from: "2026-10", to: "2027-02" })).toEqual({ from: "2026-10-01", to: "2027-02-01", page: 1 });
    expect(feeFiltersSchema.parse({ from: "2027-02", to: "2026-10" })).toEqual({ from: "2026-10-01", to: "2027-02-01", page: 1 });
    expect(feeFiltersSchema.parse({ from: "2026-11" })).toEqual({ from: "2026-11-01", page: 1 });
    expect(feeFiltersSchema.parse({ to: "2026-11" })).toEqual({ to: "2026-11-01", page: 1 });
  });
});

describe("vista previa", () => {
  it("ordinaria: meses, lotes con residente, cuotas nuevas y valor total", async () => {
    // 3 meses libres × 3 lotes con residente = 9.
    expect(await previewFeeGeneration(db, staff(), input(), TODAY)).toEqual({
      periods: ["2027-01-01", "2027-02-01", "2027-03-01"],
      kind: "ordinary",
      amount: 348_000,
      months: 3,
      lots: 3,
      newFees: 9,
      skippedFees: 0,
      totalAmount: 9 * 348_000,
      overdueMonths: 0,
    });
    // Agosto de 2026 está libre y ya pasó su último día sin mora.
    expect((await previewFeeGeneration(db, staff(), input({ periods: ["2026-08"] }), TODAY)).overdueMonths).toBe(1);
  });

  it("extraordinaria: se puede en un mes que ya tiene la ordinaria, y no genera mora", async () => {
    const extra = input({ periods: ["2026-11", "2026-12"], kind: "extraordinary", amount: "100.000", note: EXTRA_NOTE });
    expect(await previewFeeGeneration(db, staff(), extra, TODAY)).toMatchObject({
      months: 2,
      lots: 3,
      newFees: 6,
      skippedFees: 0,
      totalAmount: 600_000,
      overdueMonths: 0,
    });
  });

  it("no escribe nada", async () => {
    const before = await countFees("true");
    await previewFeeGeneration(db, staff(), input(), TODAY);
    expect(await countFees("true")).toBe(before);
    expect(await rows(`select count(*) as n from audit_log`)).toEqual([{ n: 0 }]);
  });
});

describe("una sola cuota ordinaria por proyecto y mes", () => {
  it("generar la ordinaria de un mes que ya la tiene falla y no crea nada", async () => {
    // Diciembre ya tiene la ordinaria (la de L1 en el fixture), aunque a L4 y L5 les falte.
    await expect(generateFees(db, staff(), confirm(2, { periods: ["2026-12"] }))).rejects.toThrow(
      /ya tiene(n)? cuota ordinaria/,
    );
    expect(await countFees(`period = '2026-12-01' and project_id = '${P1}'`)).toBe(1);
    expect(await rows(`select count(*) as n from audit_log`)).toEqual([{ n: 0 }]);
  });

  it("si un solo mes del rango ya existe, se rechaza todo y lo dice la vista previa", async () => {
    const mixed = { periods: ["2026-12", "2027-01"] };
    await expect(previewFeeGeneration(db, staff(), input(mixed), TODAY)).rejects.toThrow(
      "Diciembre de 2026 ya tiene cuota ordinaria",
    );
    await expect(generateFees(db, staff(), confirm(3, mixed))).rejects.toThrow(/ya tiene cuota ordinaria/);
    expect(await countFees(`period = '2027-01-01'`)).toBe(0);
    expect(await rows(`select count(*) as n from fee_months where period = '2027-01-01'`)).toEqual([{ n: 0 }]);
  });

  it("repetir los mismos meses falla: la segunda generación no crea nada", async () => {
    await generateFees(db, staff(), confirm(9));
    await expect(generateFees(db, staff(), confirm(0))).rejects.toThrow(
      "Enero de 2027, febrero de 2027 y marzo de 2027 ya tienen cuota ordinaria",
    );
    expect(await countFees(`kind = 'ordinary' and period >= '2027-01-01'`)).toBe(9);
  });

  it("dos generaciones iguales a la vez: una sola definición y una cuota por lote y mes", async () => {
    const results = await Promise.allSettled([generateFees(db, staff(), confirm(9)), generateFees(db, staff(), confirm(9))]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await countFees(`kind = 'ordinary' and period >= '2027-01-01'`)).toBe(9);
    expect(await rows(`select count(*) as n from fee_months where period >= '2027-01-01'`)).toEqual([{ n: 3 }]);
  });

  it("la base exige una sola definición por proyecto y mes, y enlaza cada ordinaria a la suya", async () => {
    await expect(
      sql.exec(`insert into fee_months (id, project_id, period, amount, assembly_reference, created_by)
        values (uuid(), '${P1}', '2026-12-01', 1, 'Acta', '${ADMIN}')`),
    ).rejects.toThrow(/fee_months_project_period_unique/);
    // Otro proyecto sí puede tener el mismo mes.
    await sql.exec(`insert into fee_months (id, project_id, period, amount, assembly_reference, created_by)
      values (uuid(), '${P2}', '2026-12-01', 1, 'Acta', '${ADMIN}')`);
    expect(
      await rows(`select cast(f.ordinary_period as char) as ordinary_period, m.amount from fees f
        join fee_months m on m.project_id = f.project_id and m.period = f.ordinary_period
        where f.lot_id = '${L1}' order by f.period`),
    ).toEqual([
      { ordinary_period: "2026-10-01", amount: 348_000 },
      { ordinary_period: "2026-11-01", amount: 348_000 },
      { ordinary_period: "2026-12-01", amount: 348_000 },
    ]);
  });
});

describe("generación", () => {
  it("crea la definición del mes y una cuota por mes para cada lote con residente, con bitácora", async () => {
    const result = await generateFees(db, staff(), confirm(9));
    expect(result).toMatchObject({ created: 9, skipped: 0, totalAmount: 9 * 348_000 });

    expect(
      await rows(`select cast(period as char) as period, amount, assembly_reference from fee_months
        where project_id = '${P1}' and period >= '2027-01-01' order by period`),
    ).toEqual(
      ["2027-01-01", "2027-02-01", "2027-03-01"].map((period) => ({
        period,
        amount: 348_000,
        assembly_reference: "Acta 12 de 2026",
      })),
    );
    expect(
      await rows(`select lot_id, cast(period as char) as period, kind, amount from fees
        where period >= '2027-01-01' and project_id = '${P1}' order by lot_id, period`),
    ).toEqual(
      [L1, L4, L5].flatMap((lot_id) =>
        ["2027-01-01", "2027-02-01", "2027-03-01"].map((period) => ({ lot_id, period, kind: "ordinary", amount: 348_000 })),
      ),
    );

    const audit = await rows<{ action: string; actor_user_id: string; project_id: string; after: Record<string, unknown> }>(
      `select action, actor_user_id, project_id, after from audit_log order by action, json_value(\`after\`, '$.lotId'), json_value(\`after\`, '$.period')`,
    );
    expect(audit).toHaveLength(10);
    expect(audit.every((a) => a.actor_user_id === ADMIN && a.project_id === P1)).toBe(true);
    const details = {
      generationId: result.generationId,
      periods: ["2027-01-01", "2027-02-01", "2027-03-01"],
      kind: "ordinary",
      amount: 348_000,
      assemblyReference: "Acta 12 de 2026",
    };
    expect(audit[0]).toMatchObject({ action: "fee.created", after: { ...details, lotId: L1, period: "2027-01-01" } });
    expect(audit.at(-1)).toMatchObject({
      action: "fees.generated",
      after: { ...details, months: 3, lots: 3, created: 9, skipped: 0, totalAmount: 9 * 348_000 },
    });
  });

  it("los lotes sin residente o con el residente dado de baja no reciben cuota", async () => {
    await generateFees(db, staff(), confirm(9));
    expect(await countFees(`lot_id in ('${L2}', '${L6}') and period >= '2027-01-01'`)).toBe(0);
    // El estado del lote no importa: L5 está disponible pero tiene residente.
    expect(await countFees(`lot_id = '${L5}'`)).toBe(3);
  });

  it("si las cuotas cambiaron desde la vista previa, no genera nada", async () => {
    // A L2 le asignan residente después de la vista previa.
    await sql.exec(`insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P1}', '${L2}', '${R3}', 'owner')`);
    await expect(generateFees(db, staff(), confirm(9))).rejects.toThrow("Las cuotas cambiaron desde la vista previa");
    expect(await countFees(`period >= '2027-01-01' and project_id = '${P1}'`)).toBe(0);
    expect(await rows(`select count(*) as n from fee_months where period >= '2027-01-01'`)).toEqual([{ n: 0 }]);
    expect(await rows(`select count(*) as n from audit_log`)).toEqual([{ n: 0 }]);
  });

  it("extraordinaria: cada confirmación crea una nueva por lote y mes, sin definición mensual", async () => {
    const extra = (n: number) =>
      confirm(n, { kind: "extraordinary", amount: "100.000", assemblyReference: "Acta 13", note: EXTRA_NOTE });
    expect(await generateFees(db, staff(), extra(9))).toMatchObject({ created: 9, skipped: 0, totalAmount: 900_000 });
    await generateFees(db, staff(), extra(9));
    expect(await countFees(`kind = 'extraordinary'`)).toBe(18);
    expect(await rows(`select count(*) as n from fee_months where period >= '2027-01-01'`)).toEqual([{ n: 0 }]);
    // Cada confirmación crea su definición de cada mes (6), con la nota.
    expect(await rows(`select count(*) as n, min(note) as note from extraordinary_fees`)).toEqual([{ n: 6, note: EXTRA_NOTE }]);
  });

  it("sin lotes con residente no genera nada", async () => {
    await sql.exec(`delete from lot_residents where project_id = '${P1}'`);
    expect(await previewFeeGeneration(db, staff(), input(), TODAY)).toMatchObject({ lots: 0, newFees: 0 });
    await expect(generateFees(db, staff(), confirm(0))).rejects.toThrow("no tiene lotes con residente asignado");
    expect(await rows(`select count(*) as n from fee_months where period >= '2027-01-01'`)).toEqual([{ n: 0 }]);
  });

  it("la cuota generada es inmutable", async () => {
    await generateFees(db, staff(), confirm(9));
    await expect(sql.exec(`update fees set amount = 1 where lot_id = '${L4}'`)).rejects.toThrow();
    await expect(sql.exec(`delete from fees where lot_id = '${L4}'`)).rejects.toThrow();
  });
});

describe("meses con ordinaria para el formulario", () => {
  it("devuelve los meses que ya tienen la ordinaria (el formulario no los ofrece)", async () => {
    const { lots, occupiedMonths } = await listFeeGenerationOptions(db, staff());
    expect(lots).toBe(3);
    // Del fixture: septiembre (L2), octubre, noviembre y diciembre (L1).
    expect(occupiedMonths).toEqual(["2026-09", "2026-10", "2026-11", "2026-12"]);
    await generateFees(db, staff(), confirm(9));
    expect((await listFeeGenerationOptions(db, staff())).occupiedMonths).toEqual([
      "2026-09",
      "2026-10",
      "2026-11",
      "2026-12",
      "2027-01",
      "2027-02",
      "2027-03",
    ]);
  });

  it("solo el proyecto de la sesión, y solo superadmin y admin", async () => {
    const p2Options = await listFeeGenerationOptions(db, p2);
    expect(p2Options.lots).toBe(1);
    expect(p2Options.occupiedMonths).toEqual(["2026-09"]);
    await expect(listFeeGenerationOptions(db, staff("consejo"))).rejects.toThrow(ForbiddenError);
    await expect(listFeeGenerationOptions(db, staff("contador"))).rejects.toThrow(ForbiddenError);
  });
});

describe("listado agrupado por mes", () => {
  it("la ordinaria es una fila por mes con su valor vigente; despliega sus lotes", async () => {
    await generateFees(db, staff(), confirm(3, { periods: ["2027-01"] }));
    // L4 recibió la de diciembre a mitad de mes (proporcional): sigue en la misma fila del mes.
    await sql.exec(`insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by, assigned_on)
      values (uuid(), '${P1}', '${L4}', '2026-12-01', 'ordinary', 157161, 'Acta 12', '${ADMIN}', '2026-12-18')`);
    const { rows: groups, total } = await listFeeGroups(db, staff(), feeFiltersSchema.parse({}), TODAY);
    expect(total).toBe(5);
    expect(
      groups.map(({ period, kind, amount, lots, totalAmount, editable }) => ({ period, kind, amount, lots, totalAmount, editable })),
    ).toEqual([
      { period: "2027-01-01", kind: "ordinary", amount: 348_000, lots: 3, totalAmount: 1_044_000, editable: true },
      { period: "2026-12-01", kind: "ordinary", amount: 348_000, lots: 2, totalAmount: 505_161, editable: true },
      { period: "2026-11-01", kind: "ordinary", amount: 348_000, lots: 1, totalAmount: 348_000, editable: false },
      { period: "2026-10-01", kind: "ordinary", amount: 348_000, lots: 1, totalAmount: 348_000, editable: false },
      { period: "2026-09-01", kind: "ordinary", amount: 1_000, lots: 1, totalAmount: 1_000, editable: false },
    ]);
    expect(groups[0]?.id).toBe("2027-01-01|ordinary|0");

    const items = await listFeeGroupItems(db, staff(), { period: "2026-12-01", kind: "ordinary", amount: 348_000 });
    expect(items.map((i) => [`${i.blockNumber}-${i.lotNumber}`, i.amount])).toEqual([
      ["4-12", 348_000],
      ["5-1", 157_161],
    ]);
  });

  it("filtra por periodo y tipo; las extraordinarias futuras son editables, con su nota", async () => {
    await generateFees(db, staff(), confirm(9, { kind: "extraordinary", amount: "100.000", note: EXTRA_NOTE }));
    const extra = await listFeeGroups(db, staff(), feeFiltersSchema.parse({ kind: "extraordinary" }), TODAY);
    expect(extra.total).toBe(3);
    expect(
      extra.rows.every(
        (r) => r.kind === "extraordinary" && r.amount === 100_000 && r.lots === 3 && r.editable && r.note === EXTRA_NOTE,
      ),
    ).toBe(true);
    const oct = await listFeeGroups(db, staff(), feeFiltersSchema.parse({ period: "2026-10", kind: "ordinary" }), TODAY);
    expect(oct.rows).toMatchObject([{ period: "2026-10-01", kind: "ordinary", lots: 1 }]);
  });

  it("filtra por un rango de meses, con los dos extremos incluidos", async () => {
    const list = async (filters: Record<string, string>) =>
      (await listFeeGroups(db, staff(), feeFiltersSchema.parse({ kind: "ordinary", ...filters }), TODAY)).rows.map(
        (r) => r.period,
      );
    expect(await list({ from: "2026-10", to: "2026-11" })).toEqual(["2026-11-01", "2026-10-01"]);
    expect(await list({ from: "2026-11" })).toEqual(["2026-12-01", "2026-11-01"]);
    expect(await list({ to: "2026-09" })).toEqual(["2026-09-01"]);
    expect(await list({ from: "2026-12", to: "2026-12" })).toEqual(["2026-12-01"]);
  });

  it("meses con cuotas, para el filtro: solo los del proyecto de la sesión", async () => {
    expect(await listFeePeriods(db, staff())).toEqual(["2026-09-01", "2026-10-01", "2026-11-01", "2026-12-01"]);
    expect(await listFeePeriods(db, p2)).toEqual(["2026-09-01"]);
  });
});

describe("aislamiento por proyecto", () => {
  it("solo genera y lista en el proyecto de la sesión; el mismo mes puede existir en otro proyecto", async () => {
    await generateFees(db, staff(), confirm(9));
    expect(await countFees(`project_id = '${P2}' and period >= '2027-01-01'`)).toBe(0);

    // En P2 solo cuenta su lote L3, y sus meses están libres aunque P1 ya los tenga.
    expect(await previewFeeGeneration(db, p2, input(), TODAY)).toMatchObject({ lots: 1, newFees: 3, skippedFees: 0 });
    await generateFees(db, p2, confirm(3));
    expect(await rows(`select distinct lot_id from fees where project_id = '${P2}' and period >= '2027-01-01'`)).toEqual([
      { lot_id: L3 },
    ]);

    const jan = { period: "2027-01-01", kind: "ordinary", amount: 348_000 } as const;
    expect((await listFeeGroupItems(db, staff(), jan)).map((i) => `${i.blockNumber}-${i.lotNumber}`)).toEqual([
      "4-12",
      "5-1",
      "5-2",
    ]);
    expect((await listFeeGroupItems(db, p2, jan)).map((i) => `${i.blockNumber}-${i.lotNumber}`)).toEqual(["4-12"]);
    const listP2 = await listFeeGroups(db, p2, feeFiltersSchema.parse({}), TODAY);
    expect(listP2.total).toBe(4);
    expect(listP2.rows.every((r) => r.lots === 1)).toBe(true);
  });
});

describe("permisos", () => {
  it.each(["consejo", "contador"] as const)("%s no puede generar ni ver la vista previa, pero sí listar", async (role) => {
    await expect(previewFeeGeneration(db, staff(role), input(), TODAY)).rejects.toThrow(ForbiddenError);
    await expect(generateFees(db, staff(role), confirm(9))).rejects.toThrow(ForbiddenError);
    expect((await listFeeGroups(db, staff(role), feeFiltersSchema.parse({}))).total).toBe(4);
    expect(await countFees("true")).toBe(5);
  });

  it("superadmin y admin pueden generar en su proyecto activo", async () => {
    expect(await generateFees(db, staff("superadmin"), confirm(9))).toMatchObject({ created: 9 });
    expect(await generateFees(db, staff("admin"), confirm(3, { periods: ["2027-04"] }))).toMatchObject({
      created: 3,
    });
  });

});

describe("mora sobre las cuotas generadas", () => {
  it("la ordinaria causa mora desde el día siguiente al vencimiento; la extraordinaria no", async () => {
    // La ordinaria de diciembre de L4 (el mes ya existe: se enlaza a su definición).
    await sql.exec(`insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by)
      values (uuid(), '${P1}', '${L4}', '2026-12-01', 'ordinary', 348000, 'Acta 12', '${ADMIN}')`);
    await generateFees(db, staff(), confirm(3, { periods: ["2026-11"], kind: "extraordinary", amount: "100.000", note: EXTRA_NOTE }));

    const balance = await computeLotBalance(db, { projectId: P1, lotId: L4 }, TODAY);
    // Diciembre: $348.000 del 2 al 18 (17 días) al 25 % EA, interés simple = $3.618, como la del fixture.
    expect(balance.fees.map((f) => [f.period, f.kind, f.capital, f.interest])).toEqual([
      ["2026-11-01", "extraordinary", 100_000, 0],
      ["2026-12-01", "ordinary", 348_000, 3_618],
    ]);
    expect(balance.total).toBe(448_000 + 3_618);
  });

  it("antes de la gracia no hay mora", async () => {
    await sql.exec(`insert into ibc_rates (month, rate_pct, recorded_by) values ('2027-01-01', 17.5, '${ADMIN}')`);
    await generateFees(db, staff(), confirm(3, { periods: ["2027-01"] }));
    const balance = await computeLotBalance(db, { projectId: P1, lotId: L4 }, "2027-01-05");
    expect(balance.fees).toMatchObject([{ period: "2027-01-01", capital: 348_000, interest: 0 }]);
  });
});

describe("multas", () => {
  const fineForm = {
    month: "10",
    year: "2026",
    blockNumber: "5",
    lotNumber: "1",
    amount: "80.000",
    reason: "Ruido después de las 10 p. m.",
    reference: "Decisión del consejo 3 de 2026",
  };
  const fine = (over: Record<string, string> = {}) => fineSchema.parse({ ...fineForm, ...over });

  it("se registra a un solo lote vendido, con motivo y referencia, y queda en audit_log", async () => {
    const { id } = await recordFine(db, staff(), fine());
    expect(await rows(`select lot_id, cast(period as char) as period, kind, amount, reason, assembly_reference from fees where id = '${id}'`)).toEqual([
      {
        lot_id: L4,
        period: "2026-10-01",
        kind: "fine",
        amount: 80_000,
        reason: "Ruido después de las 10 p. m.",
        assembly_reference: "Decisión del consejo 3 de 2026",
      },
    ]);
    expect(await rows(`select action, entity_type, entity_id, actor_user_id, after from audit_log`)).toEqual([
      {
        action: "fee.created",
        entity_type: "fee",
        entity_id: id,
        actor_user_id: ADMIN,
        after: {
          lotId: L4,
          period: "2026-10-01",
          kind: "fine",
          amount: 80_000,
          assemblyReference: "Decisión del consejo 3 de 2026",
          reason: "Ruido después de las 10 p. m.",
        },
      },
    ]);
  });

  it("permite varias multas por lote y periodo", async () => {
    await recordFine(db, staff(), fine());
    await recordFine(db, staff(), fine({ reason: "Mascota sin correa" }));
    expect(await rows(`select count(*) as n from fees where lot_id = '${L4}' and kind = 'fine' and period = '2026-10-01'`)).toEqual([
      { n: 2 },
    ]);
  });

  it("no genera mora aunque esté vencida y va después de la ordinaria del mismo periodo", async () => {
    await sql.exec(`insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by)
      values (uuid(), '${P1}', '${L4}', '2026-12-01', 'ordinary', 348000, 'Acta 12', '${ADMIN}')`);
    await recordFine(db, staff(), fine({ month: "12", year: "2026" }));
    const balance = await computeLotBalance(db, { projectId: P1, lotId: L4 }, TODAY);
    expect(balance.fees.map((f) => [f.period, f.kind, f.capital, f.interest])).toEqual([
      ["2026-12-01", "ordinary", 348_000, 3_618],
      ["2026-12-01", "fine", 80_000, 0],
    ]);
    // Una multa de un mes sin IBC registrado tampoco lo necesita.
    await recordFine(db, staff(), fine({ month: "01", year: "2025" }));
    expect((await computeLotBalance(db, { projectId: P1, lotId: L4 }, TODAY)).fees).toContainEqual(
      expect.objectContaining({ period: "2025-01-01", kind: "fine", capital: 80_000, interest: 0 }),
    );
  });

  it("exige motivo y referencia", () => {
    for (const [field, value] of [
      ["reason", " "],
      ["reason", "x".repeat(301)],
      ["reference", ""],
      ["amount", "0"],
      ["lotNumber", ""],
      ["month", ""],
      ["month", "13"],
      ["year", "1999"],
    ] as const) {
      const result = fineSchema.safeParse({ ...fineForm, [field]: value });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.path).toEqual([field]);
    }
  });

  it("la base exige el motivo en las multas y lo prohíbe en las cuotas", async () => {
    const insert = (kind: string, reason: string) =>
      sql.exec(`insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, reason, created_by)
        values (uuid(), '${P1}', '${L4}', '2026-10-01', '${kind}', 1000, 'Acta', ${reason}, '${ADMIN}')`);
    await expect(insert("fine", "null")).rejects.toThrow();
    await expect(insert("fine", "' '")).rejects.toThrow();
    await expect(insert("ordinary", "'motivo'")).rejects.toThrow();
    // Con motivo, la multa entra (`exec` no devuelve filas).
    await expect(insert("fine", "'Motivo'")).resolves.toBeUndefined();
  });

  it("lotes disponibles o inexistentes no reciben multas", async () => {
    await expect(recordFine(db, staff(), fine({ lotNumber: "2" }))).rejects.toThrow("solo los lotes con propietario reciben multas");
    await expect(recordFine(db, staff(), fine({ lotNumber: "99" }))).rejects.toThrow("Ese lote no existe en este proyecto.");
  });

  it("aislamiento: solo en el proyecto de la sesión", async () => {
    // 4-13 existe en P1 (L2) pero no en P2.
    await expect(recordFine(db, p2, fine({ blockNumber: "4", lotNumber: "13" }))).rejects.toThrow("Ese lote no existe en este proyecto.");
    // 4-12 existe en los dos: en P2 la multa va a su propio lote (L3).
    await recordFine(db, p2, fine({ blockNumber: "4", lotNumber: "12" }));
    expect(await rows(`select project_id, lot_id from fees where kind = 'fine'`)).toEqual([{ project_id: P2, lot_id: L3 }]);
    expect((await listFeeGroups(db, staff(), feeFiltersSchema.parse({ kind: "fine" }))).total).toBe(0);
    expect((await listFeeGroups(db, p2, feeFiltersSchema.parse({ kind: "fine" }))).rows).toMatchObject([
      { period: "2026-10-01", kind: "fine", amount: 80_000, lots: 1 },
    ]);
    expect(await listFeeGroupItems(db, p2, { period: "2026-10-01", kind: "fine", amount: 80_000 })).toMatchObject([
      { blockNumber: "4", lotNumber: "12", reason: "Ruido después de las 10 p. m." },
    ]);
  });

  it("permisos: consejo y contador no registran multas", async () => {
    await expect(recordFine(db, staff("consejo"), fine())).rejects.toThrow(ForbiddenError);
    await expect(recordFine(db, staff("contador"), fine())).rejects.toThrow(ForbiddenError);
    expect(await rows(`select count(*) as n from fees where kind = 'fine'`)).toEqual([{ n: 0 }]);
  });

  it("la generación masiva no acepta multas", () => {
    expect(feeGenerationSchema.safeParse({ ...form, kind: "fine" }).success).toBe(false);
  });
});
