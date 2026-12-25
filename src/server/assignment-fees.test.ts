import { beforeEach, describe, expect, it } from "vitest";

import type { CurrentFeeChoice } from "@/lib/current-fee";
import { createResidentSchema, updateResidentSchema } from "@/lib/validation/resident";
import { ACTOR, sharedPanelDb, LOT_1, LOT_OTHER_PROJECT, P1, P2, panelSession } from "@/test/panel";

import { CURRENT_FEE_REQUIRED, referenceFees } from "./assignment-fees";
import { IMPORT_FEE_CHOICE_REQUIRED, importResidentFile, reviewResidentFile, type ImportFeeChoices } from "./resident-import";
import { createResident, deleteResident, reactivateResident, updateResident } from "./residents";

const panelDb = sharedPanelDb();

/**
 * P1 (hoy 18/12/2026): ya hay cuotas ordinarias generadas para otros lotes en
 * noviembre (pasado), diciembre (en curso), enero y febrero. Diciembre: $348.000
 * en dos lotes y $350.000 en uno (manda el más común). Enero: empate entre
 * $348.000 y $350.000 (manda el de la cuota más reciente: $350.000).
 */
const LOT_10_2 = "20000000-0000-4000-8000-000000000002";
const LOT_4_2 = "20000000-0000-4000-8000-000000000003";
const LOT_9_8 = "20000000-0000-4000-8000-000000000098";
const LOT_9_9 = "20000000-0000-4000-8000-000000000099";
const SECRET = "s".repeat(32);
const NOW = new Date("2026-12-18T15:00:00Z");

let ctx: Awaited<ReturnType<typeof panelDb.fresh>>;
const deps = (projectId = P1, now = NOW) => ({ db: ctx.db, session: panelSession("admin", projectId), secret: SECRET, now });
const form = {
  fullName: "María Gómez",
  cedula: "1020304050",
  phone: "",
  email: "",
  consentDate: "2026-12-01",
  consentChannel: "paper",
  lots: [{ lotId: LOT_10_2, relation: "owner" }],
};
const create = (choice?: CurrentFeeChoice, over: object = {}, projectId = P1) =>
  createResident(deps(projectId), createResidentSchema.parse({ ...form, ...over }), choice);

type FeeRow = { period: string; amount: number; assembly_reference: string; assigned_on: string | null };
const feesOf = async (lotId: string) =>
  (
    await ctx.sql.query<FeeRow>(
      `select cast(period as char) as period, amount, assembly_reference, cast(assigned_on as char) as assigned_on from fees
        where lot_id = '${lotId}' and kind = 'ordinary' order by period`,
    )
  ).rows;
const count = async (statement: string) => (await ctx.sql.query<{ n: number }>(statement)).rows[0]?.n;

beforeEach(async () => {
  ctx = await panelDb.fresh();
  const fee = (lot: string, period: string, amount: number, createdAt: string, ref = "Acta 12") =>
    // MariaDB no acepta la `Z` de ISO en un datetime: la hora va en UTC sin zona.
    `(uuid(), '${P1}', '${lot}', '${period}', 'ordinary', ${amount}, '${ref}', '${ACTOR}', '${createdAt.replace("T", " ").replace("Z", "")}')`;
  await ctx.sql.exec(`
    insert into lots (id, project_id, block_number, lot_number, area_m2, location, status) values
      ('${LOT_9_8}', '${P1}', '9', '8', 100, 'middle', 'sold'), ('${LOT_9_9}', '${P1}', '9', '9', 100, 'middle', 'sold');
    -- Definición de cada mes: es la que fija el monto de los lotes que se asignan después.
    insert into fee_months (id, project_id, period, amount, assembly_reference, created_by) values
      (uuid(), '${P1}', '2026-11-01', 348000, 'Acta 12', '${ACTOR}'), (uuid(), '${P1}', '2026-12-01', 348000, 'Acta 12', '${ACTOR}'),
      (uuid(), '${P1}', '2027-01-01', 350000, 'Acta 13', '${ACTOR}'), (uuid(), '${P1}', '2027-02-01', 348000, 'Acta 12', '${ACTOR}');
    insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by, created_at) values
      ${[
        fee(LOT_1, "2026-11-01", 348_000, "2026-11-01T12:00:00Z"),
        fee(LOT_1, "2026-12-01", 348_000, "2026-12-01T12:00:00Z"),
        fee(LOT_9_8, "2026-12-01", 348_000, "2026-12-01T12:00:00Z"),
        fee(LOT_9_9, "2026-12-01", 350_000, "2026-12-01T12:00:00Z"),
        fee(LOT_1, "2027-01-01", 348_000, "2026-12-02T12:00:00Z"),
        fee(LOT_9_9, "2027-01-01", 350_000, "2026-12-03T12:00:00Z", "Acta 13"),
        fee(LOT_1, "2027-02-01", 348_000, "2026-12-02T12:00:00Z"),
      ].join(",\n")};
  `);
});

describe("cuota de referencia de cada mes", () => {
  it("el monto y el acta de la definición del mes, no los de las cuotas de los lotes", async () => {
    expect(await referenceFees(ctx.db, P1, "2026-12-01")).toEqual([
      { period: "2026-12-01", amount: 348_000, assemblyReference: "Acta 12" },
      { period: "2027-01-01", amount: 350_000, assemblyReference: "Acta 13" },
      { period: "2027-02-01", amount: 348_000, assemblyReference: "Acta 12" },
    ]);
  });
});

describe("alta de un residente cuando ya hay cuotas generadas", () => {
  it("cuota completa: mes en curso con el día del alta y los meses siguientes; nunca los pasados", async () => {
    await create({ option: "full" });
    expect(await feesOf(LOT_10_2)).toEqual([
      { period: "2026-12-01", amount: 348_000, assembly_reference: "Acta 12", assigned_on: "2026-12-18" },
      { period: "2027-01-01", amount: 350_000, assembly_reference: "Acta 13", assigned_on: null },
      { period: "2027-02-01", amount: 348_000, assembly_reference: "Acta 12", assigned_on: null },
    ]);
  });

  it("proporcional: 14 de 31 días (del 18 al 31, incluido el del alta)", async () => {
    await create({ option: "proportional" });
    expect((await feesOf(LOT_10_2))[0]).toMatchObject({ period: "2026-12-01", amount: 157_161 });
  });

  it("proporcional en febrero (28 días), alta el último día", async () => {
    await ctx.sql.exec(`
      insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by) values
        (uuid(), '${P1}', '${LOT_1}', '2027-03-01', 'ordinary', 348000, 'Acta 12', '${ACTOR}')`);
    await createResident(
      deps(P1, new Date("2027-02-28T15:00:00Z")),
      createResidentSchema.parse(form),
      { option: "proportional" },
    );
    expect(await feesOf(LOT_10_2)).toEqual([
      { period: "2027-02-01", amount: 12_429, assembly_reference: "Acta 12", assigned_on: "2027-02-28" },
      { period: "2027-03-01", amount: 348_000, assembly_reference: "Acta 12", assigned_on: null },
    ]);
  });

  it("alta el día 1: la proporcional es la cuota completa", async () => {
    await createResident(deps(P1, new Date("2026-12-01T15:00:00Z")), createResidentSchema.parse(form), {
      option: "proportional",
    });
    expect((await feesOf(LOT_10_2))[0]).toMatchObject({ amount: 348_000, assigned_on: "2026-12-01" });
  });

  it("sin cuota de este mes: solo los meses siguientes", async () => {
    await create({ option: "none" });
    expect((await feesOf(LOT_10_2)).map((f) => f.period)).toEqual(["2027-01-01", "2027-02-01"]);
  });

  it("monto manual: entero ≤ la cuota completa", async () => {
    await create({ option: "manual", amount: 100_000 });
    expect((await feesOf(LOT_10_2))[0]).toMatchObject({ period: "2026-12-01", amount: 100_000 });
  });

  it("monto manual mayor que la completa: no se guarda nada", async () => {
    await expect(create({ option: "manual", amount: 348_001 })).rejects.toThrow(/no puede superar la cuota completa/);
    expect(await count(`select count(*) as n from residents`)).toBe(0);
    expect(await feesOf(LOT_10_2)).toEqual([]);
  });

  it("sin elegir la opción del mes en curso: no se guarda nada", async () => {
    await expect(create()).rejects.toThrow(CURRENT_FEE_REQUIRED);
    expect(await count(`select count(*) as n from residents`)).toBe(0);
    expect(await count(`select count(*) as n from lot_residents`)).toBe(0);
  });

  it("registra en audit_log la opción, el monto y cada cuota creada", async () => {
    await create({ option: "proportional" });
    const audit = await ctx.audit();
    expect(audit.find((a) => a.action === "lot.assignment_fees")).toMatchObject({
      project_id: P1,
      entity_id: LOT_10_2,
      actor_user_id: ACTOR,
      after: {
        currentMonth: { period: "2026-12-01", option: "proportional", fullAmount: 348_000, amount: 157_161, assignedOn: "2026-12-18" },
        createdPeriods: ["2026-12-01", "2027-01-01", "2027-02-01"],
        skippedExisting: [],
      },
    });
    expect(audit.filter((a) => a.action === "fee.created").map((a) => a.after)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: "lot_assignment", lotId: LOT_10_2, period: "2026-12-01", amount: 157_161 }),
        expect.objectContaining({ source: "lot_assignment", lotId: LOT_10_2, period: "2027-01-01", amount: 350_000 }),
      ]),
    );
  });

  it("la opción «ninguna» también queda en audit_log, con monto 0", async () => {
    await create({ option: "none" });
    const entry = (await ctx.audit()).find((a) => a.action === "lot.assignment_fees");
    expect(entry?.after).toMatchObject({ currentMonth: { option: "none", fullAmount: 348_000, amount: 0 } });
  });
});

describe("no se duplican cuotas existentes", () => {
  it("si el lote ya tiene la ordinaria de un mes (de un residente anterior), no se toca", async () => {
    await ctx.sql.exec(`
      insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by) values
        (uuid(), '${P1}', '${LOT_10_2}', '2027-01-01', 'ordinary', 300000, 'Acta 9', '${ACTOR}')`);
    await create({ option: "full" });
    expect(await feesOf(LOT_10_2)).toMatchObject([
      { period: "2026-12-01", amount: 348_000 },
      { period: "2027-01-01", amount: 300_000, assembly_reference: "Acta 9" },
      { period: "2027-02-01", amount: 348_000 },
    ]);
    const entry = (await ctx.audit()).find((a) => a.action === "lot.assignment_fees");
    expect(entry?.after).toMatchObject({ skippedExisting: ["2027-01-01"] });
  });

  it("si el lote ya tiene la del mes en curso, no se pide elegir", async () => {
    await ctx.sql.exec(`
      insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by) values
        (uuid(), '${P1}', '${LOT_10_2}', '2026-12-01', 'ordinary', 348000, 'Acta 12', '${ACTOR}')`);
    await create();
    expect((await feesOf(LOT_10_2)).map((f) => [f.period, f.assigned_on])).toEqual([
      ["2026-12-01", null],
      ["2027-01-01", null],
      ["2027-02-01", null],
    ]);
  });

  it("editar sin cambiar los lotes no crea cuotas; agregar un lote solo las crea para el nuevo", async () => {
    const id = await create({ option: "full" });
    const update = (lots: object[]) =>
      updateResident(deps(), id, updateResidentSchema.parse({ ...form, cedula: "", lots }), { option: "none" });
    await update([{ lotId: LOT_10_2, relation: "owner" }]);
    expect(await count(`select count(*) as n from fees where lot_id = '${LOT_10_2}'`)).toBe(3);

    await update([
      { lotId: LOT_10_2, relation: "owner" },
      { lotId: LOT_4_2, relation: "tenant" },
    ]);
    expect(await count(`select count(*) as n from fees where lot_id = '${LOT_10_2}'`)).toBe(3);
    expect((await feesOf(LOT_4_2)).map((f) => f.period)).toEqual(["2027-01-01", "2027-02-01"]);
  });
});

describe("reactivación", () => {
  it("el lote nuevo recibe las cuotas con la opción elegida", async () => {
    const id = await create({ option: "full" });
    await deleteResident({ db: ctx.db, session: panelSession("admin"), now: NOW }, id);
    await expect(reactivateResident({ db: ctx.db, session: panelSession("admin"), now: NOW }, id, [
      { lotId: LOT_4_2, relation: "owner" },
    ])).rejects.toThrow(CURRENT_FEE_REQUIRED);
    await reactivateResident(
      { db: ctx.db, session: panelSession("admin"), now: NOW },
      id,
      [{ lotId: LOT_4_2, relation: "owner" }],
      { option: "manual", amount: 50_000 },
    );
    expect((await feesOf(LOT_4_2)).map((f) => [f.period, f.amount])).toEqual([
      ["2026-12-01", 50_000],
      ["2027-01-01", 350_000],
      ["2027-02-01", 348_000],
    ]);
  });
});

describe("aislamiento por proyecto", () => {
  it("un proyecto sin cuotas generadas no crea ninguna ni pide elegir, aunque otro proyecto sí las tenga", async () => {
    await create(undefined, { lots: [{ lotId: LOT_OTHER_PROJECT, relation: "owner" }] }, P2);
    expect(await feesOf(LOT_OTHER_PROJECT)).toEqual([]);
    expect(await count(`select count(*) as n from fees where project_id = '${P2}'`)).toBe(0);
  });
});

describe("importación por Excel", () => {
  const csv = (text: string) => new TextEncoder().encode(text);
  const file = (fee10: string, fee4: string) =>
    csv(
      "nombre;cedula;manzana;lote;cuota_mes_actual\n" +
        `María Gómez;1020304050;10;2;${fee10}\n` +
        `Pedro Ruiz;79000111;4;2;${fee4}\n`,
    );
  const d = () => ({ db: ctx.db, session: panelSession("admin"), secret: SECRET, now: NOW });

  const importChecked = async (bytes: Uint8Array, counts: { residents: number; lots: number }, choices: ImportFeeChoices = {}) => {
    const { feesToken } = await reviewResidentFile(d(), bytes);
    return importResidentFile(d(), bytes, { ...counts, feesToken }, choices);
  };

  it("usa la columna por lote; la celda vacía queda sin decidir y se elige en la pantalla", async () => {
    const bytes = file("proporcional", "");
    const review = await reviewResidentFile(d(), bytes);
    expect(review.errors).toEqual([]);
    expect(review.currentFee).toMatchObject({ period: "2026-12-01", amount: 348_000 });
    expect(review.currentFeePending).toBe(1);
    await expect(importChecked(bytes, { residents: 2, lots: 2 })).rejects.toThrow(IMPORT_FEE_CHOICE_REQUIRED);
    expect(await count(`select count(*) as n from residents`)).toBe(0);

    await importChecked(bytes, { residents: 2, lots: 2 }, { ordinary: { option: "none" } });
    expect((await feesOf(LOT_10_2)).map((f) => [f.period, f.amount])).toEqual([
      ["2026-12-01", 157_161],
      ["2027-01-01", 350_000],
      ["2027-02-01", 348_000],
    ]);
    expect((await feesOf(LOT_4_2)).map((f) => f.period)).toEqual(["2027-01-01", "2027-02-01"]);
    const options = (await ctx.audit())
      .filter((a) => a.action === "lot.assignment_fees")
      .map((a) => [a.entity_id, (a.after?.currentMonth as { option: string }).option]);
    expect(options).toEqual(expect.arrayContaining([[LOT_10_2, "proportional"], [LOT_4_2, "none"]]));
  });

  it("monto manual y completa", async () => {
    await importChecked(file("120.000", "completa"), { residents: 2, lots: 2 });
    expect((await feesOf(LOT_10_2))[0]).toMatchObject({ amount: 120_000 });
    expect((await feesOf(LOT_4_2))[0]).toMatchObject({ amount: 348_000 });
  });

  it("un valor inválido o un monto mayor que la cuota completa es un error de la fila", async () => {
    const review = await reviewResidentFile(d(), file("media", "400.000"));
    expect(review.errors).toEqual([
      { row: 2, message: expect.stringMatching(/cuota_mes_actual/) },
      { row: 3, message: expect.stringMatching(/no puede superar la completa/) },
    ]);
  });

  it("sin cuotas del mes en curso, la columna falta y no se pregunta", async () => {
    const review = await reviewResidentFile(
      { ...d(), session: panelSession("admin", P2) },
      csv("nombre;cedula;manzana;lote\nMaría Gómez;1020304050;4;12\n"),
    );
    expect(review).toMatchObject({ errors: [], currentFee: null, currentFeePending: 0 });
  });
});
