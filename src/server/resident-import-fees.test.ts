import { beforeEach, describe, expect, it } from "vitest";

import type { CurrentFeeChoice } from "@/lib/current-fee";
import { extraordinaryFeeEditConfirmSchema, extraordinaryFeeEditSchema, feeGenerationConfirmSchema, feeGenerationSchema } from "@/lib/validation/fees";
import { ADMIN, L1, NOW, P1, P2, seedPaymentsFixture, TODAY } from "@/test/payments-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";

import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { editExtraordinaryFee, generateFees, previewExtraordinaryFeeEdit, previewFeeGeneration } from "./fees";
import {
  IMPORT_FEE_CHOICE_REQUIRED,
  IMPORT_FEES_CHANGED,
  importResidentFile,
  reviewResidentFile,
  type ImportFeeChoices,
} from "./resident-import";

const shared = sharedTestDb();

/**
 * Hoy 18/12/2026 (quedan 14 de 31 días). P1: diciembre ya tiene la ordinaria
 * ($348.000) y dos extraordinarias (A $100.000, B $60.000); enero, la C ($80.000).
 * L7 y L8 están disponibles; L9 está vendido sin residente y ya tiene la
 * ordinaria de diciembre y la extraordinaria A (de una venta anterior).
 */
const L7 = "20000000-0000-4000-8000-000000000007";
const L8 = "20000000-0000-4000-8000-000000000008";
const L9 = "20000000-0000-4000-8000-000000000009";
const SECRET = "s".repeat(32);

let sql: TestSql;
let db: Db;
let A = "";
let B = "";

const staff = (projectId = P1): ProjectSession => ({
  authUserId: ADMIN,
  userName: "Ana",
  role: "admin",
  projectId,
  projectName: projectId === P1 ? "Proyecto A" : "Proyecto B",
});
const deps = (over: { now?: Date; projectId?: string } = {}) => ({
  db,
  session: staff(over.projectId),
  secret: SECRET,
  now: over.now ?? NOW,
});
const rows = async <T = Record<string, unknown>>(statement: string) => (await sql.query<T>(statement)).rows;
const count = async (statement: string) => Number((await rows<{ n: number }>(statement))[0]?.n);
const csv = (text: string) => new TextEncoder().encode(text);

async function createExtra(period: string, amount: string, note: string): Promise<string> {
  const form = { periods: [period], kind: "extraordinary", amount, note, assemblyReference: "" };
  const preview = await previewFeeGeneration(db, staff(), feeGenerationSchema.parse(form), TODAY);
  await generateFees(db, staff(), feeGenerationConfirmSchema.parse({ ...form, expectedNewFees: preview.newFees }));
  const [def] = await rows<{ id: string }>(`select id from extraordinary_fees where note = '${note}'`);
  return def?.id ?? "";
}

/** Archivo con una fila por lote: [cédula, manzana, lote, cuota_mes_actual, cuota_extraordinaria_mes_actual]. */
const file = (...lines: [string, string, string, string, string][]) =>
  csv(
    "nombre;cedula;manzana;lote;cuota_mes_actual;cuota_extraordinaria_mes_actual\n" +
      lines.map(([cedula, block, lot, fee, extra]) => `Residente ${cedula};${cedula};${block};${lot};${fee};${extra}`).join("\n") +
      "\n",
  );
const L7_EMPTY: [string, string, string, string, string] = ["79000111", "5", "7", "", ""];
const L8_EMPTY: [string, string, string, string, string] = ["79000222", "5", "8", "", ""];

/** Revisa (como la vista previa) e importa con las elecciones de la pantalla. */
async function importWith(bytes: Uint8Array, choices: ImportFeeChoices = {}, over: { now?: Date } = {}) {
  const review = await reviewResidentFile(deps(over), bytes);
  expect(review.errors).toEqual([]);
  const lots = review.residents.reduce((sum, r) => sum + r.lots.length, 0);
  return importResidentFile(deps(over), bytes, { residents: review.residents.length, lots, feesToken: review.feesToken }, choices);
}

type FeeRow = { kind: string; period: string; amount: number; definition: string | null };
const feesOf = (lotId: string) =>
  rows<FeeRow>(
    `select kind, cast(period as char) as period, amount, extraordinary_fee_id as definition from fees
      where lot_id = '${lotId}' order by period, cast(kind as char) desc, amount desc`,
  );
const decemberOf = async (lotId: string) =>
  (await feesOf(lotId)).filter((f) => f.period === "2026-12-01").map((f) => [f.kind, f.definition, f.amount]);
const nothingSaved = async () => {
  expect(await count(`select count(*) as n from residents where full_name like 'Residente %'`)).toBe(0);
  expect(await count(`select count(*) as n from fees where lot_id in ('${L7}', '${L8}')`)).toBe(0);
  expect(await count(`select count(*) as n from lots where id in ('${L7}', '${L8}') and status = 'sold'`)).toBe(0);
};
const none: CurrentFeeChoice = { option: "none" };

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  await sql.exec(`
    insert into lots (id, project_id, block_number, lot_number, area_m2, location, status) values
      ('${L7}', '${P1}', '5', '7', 100, 'middle', 'available'), ('${L8}', '${P1}', '5', '8', 100, 'middle', 'available'),
      ('${L9}', '${P1}', '5', '9', 100, 'middle', 'sold');
    update lots set status = 'sold' where id = '${L1}';
  `);
  A = await createExtra("2026-12", "100.000", "Cuota A: vía de acceso principal.");
  B = await createExtra("2026-12", "60.000", "Cuota B: pintura de la portería.");
  await createExtra("2027-01", "80.000", "Cuota C: cerramiento del lote.");
  // L9 ya tiene la ordinaria de diciembre y la A de una venta anterior.
  await sql.exec(`
    insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, extraordinary_fee_id, created_by) values
      (uuid(), '${P1}', '${L9}', '2026-12-01', 'ordinary', 348000, 'Acta 12', null, '${ADMIN}'),
      (uuid(), '${P1}', '${L9}', '2026-12-01', 'extraordinary', 100000, null, '${A}', '${ADMIN}');
  `);
});

describe("cuándo se pregunta", () => {
  it("las celdas vacías quedan sin decidir: la revisión cuenta los lotes de cada cuota", async () => {
    const review = await reviewResidentFile(deps(), file(L7_EMPTY, L8_EMPTY));
    expect(review.errors).toEqual([]);
    expect(review.currentFee).toMatchObject({ period: "2026-12-01", amount: 348_000 });
    expect(review.currentFeePending).toBe(2);
    expect(review.currentExtraFees.map((e) => [e.id, e.amount, e.note, e.pendingLots])).toEqual([
      [A, 100_000, "Cuota A: vía de acceso principal.", 2],
      [B, 60_000, "Cuota B: pintura de la portería.", 2],
    ]);
    expect(review.feesToken).toMatch(/^[0-9a-f]{64}$/);
  });

  it("un lote que ya tiene la cuota del mes no se pregunta (solo la B, que le falta)", async () => {
    const review = await reviewResidentFile(deps(), file(["79000333", "5", "9", "", ""]));
    expect(review.currentFeePending).toBe(0);
    expect(review.currentExtraFees.map((e) => [e.id, e.pendingLots])).toEqual([
      [A, 0],
      [B, 1],
    ]);
    // Basta con elegir la B; la A y la ordinaria no se tocan ni se duplican.
    await importWith(file(["79000333", "5", "9", "", ""]), { extraordinary: { [B]: { option: "full" } } });
    expect(await decemberOf(L9)).toEqual([
      ["ordinary", null, 348_000],
      ["extraordinary", A, 100_000],
      ["extraordinary", B, 60_000],
    ]);
  });

  it("un mes sin cuotas no pregunta nada y se importa sin elecciones", async () => {
    const p2 = csv("nombre;cedula;manzana;lote\nMaría Gómez;1020304050;4;12\n");
    const review = await reviewResidentFile(deps({ projectId: P2 }), p2);
    expect(review).toMatchObject({ errors: [], currentFee: null, currentFeePending: 0, currentExtraFees: [] });
    await expect(
      importResidentFile(deps({ projectId: P2 }), p2, { residents: 1, lots: 1, feesToken: review.feesToken }),
    ).resolves.toEqual({ residents: 1, lots: 1 });
  });

  it("los meses futuros siguen completos y los anteriores no se crean", async () => {
    await importWith(file(L7_EMPTY), { ordinary: none, extraordinary: { [A]: none, [B]: none } });
    expect((await feesOf(L7)).map((f) => [f.kind, f.period, f.amount])).toEqual([["extraordinary", "2027-01-01", 80_000]]);
  });
});

describe("sin elección no se guarda nada", () => {
  it.each<[string, ImportFeeChoices]>([
    ["sin ninguna", {}],
    ["falta la ordinaria", { extraordinary: { [A]: none, [B]: none } }],
    ["falta una extraordinaria", { ordinary: none, extraordinary: { [A]: none } }],
  ])("%s: rechaza toda la importación", async (_, choices) => {
    await expect(importWith(file(L7_EMPTY, L8_EMPTY), choices)).rejects.toThrow(IMPORT_FEE_CHOICE_REQUIRED);
    await nothingSaved();
    expect(await count(`select count(*) as n from audit_log where action like 'resident.%'`)).toBe(0);
  });
});

describe("cómo se elige", () => {
  it.each<[string, CurrentFeeChoice, number | null]>([
    ["completa", { option: "full" }, 348_000],
    ["proporcional", { option: "proportional" }, 157_161],
    ["no aplica", { option: "none" }, null],
    ["valor específico", { option: "manual", amount: 120_000 }, 120_000],
  ])("ordinaria %s para todos los lotes sin decidir", async (_, choice, amount) => {
    await importWith(file(L7_EMPTY, L8_EMPTY), { ordinary: choice, extraordinary: { [A]: none, [B]: none } });
    for (const lot of [L7, L8]) {
      expect(await decemberOf(lot)).toEqual(amount === null ? [] : [["ordinary", null, amount]]);
    }
  });

  it.each<[string, CurrentFeeChoice, number | null, number | null]>([
    ["completa", { option: "full" }, 100_000, 60_000],
    ["proporcional", { option: "proportional" }, 45_161, 27_097],
    ["no aplica", { option: "none" }, null, null],
    ["valor específico", { option: "manual", amount: 50_000 }, 50_000, 50_000],
  ])("extraordinarias %s", async (_, choice, a, b) => {
    await importWith(file(L7_EMPTY), { ordinary: none, extraordinary: { [A]: choice, [B]: choice } });
    const expected = [
      ...(a === null ? [] : [["extraordinary", A, a]]),
      ...(b === null ? [] : [["extraordinary", B, b]]),
    ];
    // Con el mismo valor, el orden entre A y B no importa.
    const byDefinition = (list: unknown[][]) => [...list].sort((x, y) => String(x[1]).localeCompare(String(y[1])));
    expect(byDefinition(await decemberOf(L7))).toEqual(byDefinition(expected));
  });

  it("dos extraordinarias del mismo mes con elecciones distintas", async () => {
    await importWith(file(L7_EMPTY), {
      ordinary: { option: "full" },
      extraordinary: { [A]: { option: "proportional" }, [B]: { option: "manual", amount: 10_000 } },
    });
    expect(await decemberOf(L7)).toEqual([
      ["ordinary", null, 348_000],
      ["extraordinary", A, 45_161],
      ["extraordinary", B, 10_000],
    ]);
  });

  it("mezcla: la celda del Excel manda en su fila; la elección de la pantalla, en las vacías", async () => {
    const bytes = file(["79000111", "5", "7", "completa", "ninguna"], L8_EMPTY);
    const review = await reviewResidentFile(deps(), bytes);
    expect(review.currentFeePending).toBe(1);
    expect(review.currentExtraFees.map((e) => e.pendingLots)).toEqual([1, 1]);
    await importWith(bytes, {
      ordinary: { option: "proportional" },
      extraordinary: { [A]: { option: "full" }, [B]: none },
    });
    expect(await decemberOf(L7)).toEqual([["ordinary", null, 348_000]]);
    expect(await decemberOf(L8)).toEqual([
      ["ordinary", null, 157_161],
      ["extraordinary", A, 100_000],
    ]);
  });

  it("si todas las filas deciden en el Excel, no hace falta elegir en la pantalla", async () => {
    const bytes = file(["79000111", "5", "7", "ninguna", "completa"]);
    const review = await reviewResidentFile(deps(), bytes);
    expect(review.currentFeePending).toBe(0);
    expect(review.currentExtraFees.map((e) => e.pendingLots)).toEqual([0, 0]);
    await importWith(bytes);
    expect(await decemberOf(L7)).toEqual([
      ["extraordinary", A, 100_000],
      ["extraordinary", B, 60_000],
    ]);
  });

  it("una celda no válida es un error de la fila, también vacía la otra", async () => {
    const review = await reviewResidentFile(deps(), file(["79000111", "5", "7", "media", ""], ["79000222", "5", "8", "", "varias"]));
    expect(review.errors).toEqual([
      { row: 2, message: expect.stringContaining("«cuota_mes_actual»") },
      { row: 3, message: expect.stringContaining("«cuota_extraordinaria_mes_actual»") },
    ]);
  });

  it("el valor específico de la pantalla se valida contra esa cuota", async () => {
    // $70.000 cabe en la A ($100.000) pero no en la B ($60.000).
    await expect(
      importWith(file(L7_EMPTY), {
        ordinary: none,
        extraordinary: { [A]: { option: "manual", amount: 70_000 }, [B]: { option: "manual", amount: 70_000 } },
      }),
    ).rejects.toThrow("no puede superar la cuota completa ($60.000)");
    await nothingSaved();
    await expect(
      importWith(file(L7_EMPTY), { ordinary: { option: "manual", amount: 348_001 }, extraordinary: { [A]: none, [B]: none } }),
    ).rejects.toThrow("no puede superar la cuota completa ($348.000)");
    await nothingSaved();
    await importWith(file(L7_EMPTY), {
      ordinary: none,
      extraordinary: { [A]: { option: "manual", amount: 70_000 }, [B]: { option: "manual", amount: 60_000 } },
    });
    expect(await decemberOf(L7)).toEqual([
      ["extraordinary", A, 70_000],
      ["extraordinary", B, 60_000],
    ]);
  });
});

describe("el servidor vuelve a comprobar las cuotas", () => {
  const choices: ImportFeeChoices = { ordinary: { option: "full" }, extraordinary: { [A]: { option: "full" }, [B]: { option: "full" } } };
  const counts = (feesToken: string) => ({ residents: 1, lots: 1, feesToken });

  it("si se corrigió una cuota desde la revisión, no importa nada", async () => {
    const review = await reviewResidentFile(deps(), file(L7_EMPTY));
    const edit = { id: B, amount: "70.000", note: "Cuota B: pintura de la portería." };
    const preview = await previewExtraordinaryFeeEdit(db, staff(), extraordinaryFeeEditSchema.parse(edit), NOW);
    await editExtraordinaryFee(db, staff(), extraordinaryFeeEditConfirmSchema.parse({ ...edit, expectedLots: preview.lots }), NOW);
    await expect(importResidentFile(deps(), file(L7_EMPTY), counts(review.feesToken), choices)).rejects.toThrow(IMPORT_FEES_CHANGED);
    await nothingSaved();
  });

  it("si solo cambió la nota, también pide revisar de nuevo", async () => {
    const review = await reviewResidentFile(deps(), file(L7_EMPTY));
    const edit = { id: A, amount: "100.000", note: "Cuota A: vía de acceso y cunetas." };
    const preview = await previewExtraordinaryFeeEdit(db, staff(), extraordinaryFeeEditSchema.parse(edit), NOW);
    await editExtraordinaryFee(db, staff(), extraordinaryFeeEditConfirmSchema.parse({ ...edit, expectedLots: preview.lots }), NOW);
    await expect(importResidentFile(deps(), file(L7_EMPTY), counts(review.feesToken), choices)).rejects.toThrow(IMPORT_FEES_CHANGED);
    await nothingSaved();
  });

  it("si se creó otra cuota desde la revisión, no importa nada", async () => {
    const review = await reviewResidentFile(deps(), file(L7_EMPTY));
    await createExtra("2026-12", "20.000", "Cuota D: arreglo de luminarias.");
    await expect(importResidentFile(deps(), file(L7_EMPTY), counts(review.feesToken), choices)).rejects.toThrow(IMPORT_FEES_CHANGED);
    await nothingSaved();
  });

  it("si cambió el mes desde la revisión, no importa nada", async () => {
    const review = await reviewResidentFile(deps(), file(L7_EMPTY));
    const january = new Date("2027-01-02T15:00:00Z");
    await expect(
      importResidentFile(deps({ now: january }), file(L7_EMPTY), counts(review.feesToken), choices),
    ).rejects.toThrow(IMPORT_FEES_CHANGED);
    await nothingSaved();
  });
});

describe("bitácora", () => {
  it("registra la elección aplicada a cada lote, sin datos personales", async () => {
    await importWith(file(["79000111", "5", "7", "completa", ""], L8_EMPTY), {
      ordinary: { option: "proportional" },
      extraordinary: { [A]: { option: "manual", amount: 30_000 }, [B]: none },
    });
    const log = await rows<{ action: string; entity_id: string; after: string }>(
      `select action, entity_id, cast(\`after\` as char) as after from audit_log where action in ('lot.assignment_fees', 'resident.imported')`,
    );
    const parsed = log.map((l) => ({ ...l, after: JSON.parse(l.after) as Record<string, unknown> }));
    const byLot = (lotId: string) => parsed.find((l) => l.action === "lot.assignment_fees" && l.entity_id === lotId)?.after;
    expect(byLot(L7)).toMatchObject({
      currentMonth: { option: "full", amount: 348_000 },
      extraordinary: { currentMonth: [{ id: A, option: "manual", amount: 30_000 }, { id: B, option: "none", amount: 0 }] },
    });
    expect(byLot(L8)).toMatchObject({ currentMonth: { option: "proportional", amount: 157_161 } });
    expect(parsed.find((l) => l.action === "resident.imported")?.after).toMatchObject({
      currentMonth: {
        period: "2026-12-01",
        fromFile: { ordinary: 1, extraordinary: 0 },
        chosen: {
          ordinary: { option: "proportional", lots: 1 },
          extraordinary: [
            { id: A, option: "manual", amount: 30_000, lots: 2 },
            { id: B, option: "none", lots: 2 },
          ],
        },
      },
    });
    expect(JSON.stringify(log)).not.toMatch(/79000111|79000222|Residente 7900/);
  });
});

describe("volumen", () => {
  it("1700 filas con todas las celdas vacías: una elección para todas", { timeout: 240_000 }, async () => {
    const ids = Array.from({ length: 1700 }, (_, i) => `21000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    for (let start = 0; start < ids.length; start += 500) {
      await sql.exec(
        `insert into lots (id, project_id, block_number, lot_number, area_m2, location, status) values ${ids
          .slice(start, start + 500)
          .map((id, i) => `('${id}', '${P1}', '90', '${start + i + 1}', 100, 'middle', 'available')`)
          .join(", ")};`,
      );
    }
    const bytes = csv(
      "nombre;cedula;manzana;lote;cuota_mes_actual;cuota_extraordinaria_mes_actual\n" +
        ids.map((_, i) => `Residente ${i};${80_000_000 + i};90;${i + 1};;`).join("\n"),
    );
    const review = await reviewResidentFile(deps(), bytes);
    expect(review.errors).toEqual([]);
    expect(review.currentFeePending).toBe(1700);
    expect(review.currentExtraFees.map((e) => e.pendingLots)).toEqual([1700, 1700]);
    const counts = { residents: 1700, lots: 1700, feesToken: review.feesToken };
    await expect(importResidentFile(deps(), bytes, counts)).rejects.toThrow(IMPORT_FEE_CHOICE_REQUIRED);
    expect(await count(`select count(*) as n from residents where full_name like 'Residente %'`)).toBe(0);

    await importResidentFile(deps(), bytes, counts, {
      ordinary: { option: "full" },
      extraordinary: { [A]: { option: "proportional" }, [B]: none },
    });
    const lotIn = `lot_id in (${ids.map((id) => `'${id}'`).join(", ")}) and period = '2026-12-01'`;
    expect(await count(`select count(*) as n from fees where ${lotIn} and kind = 'ordinary' and amount = 348000`)).toBe(1700);
    expect(await count(`select count(*) as n from fees where ${lotIn} and extraordinary_fee_id = '${A}' and amount = 45161`)).toBe(1700);
    expect(await count(`select count(*) as n from fees where ${lotIn} and extraordinary_fee_id = '${B}'`)).toBe(0);
  });
});
