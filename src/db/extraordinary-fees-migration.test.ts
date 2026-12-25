import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { migrate } from "drizzle-orm/mysql2/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestDb, MIGRATIONS_FOLDER, type TestDb } from "@/test/mariadb";

/*
 * La migración 0010 crea la definición de cada extraordinaria y enlaza las que
 * ya existían. Se prueba con datos del esquema anterior y simulando que falla a
 * mitad (justo después de quitar el trigger de UPDATE de `fees`): al volver a
 * correrla completa, el resultado es el mismo y el trigger vuelve a estar.
 */

const TARGET = "0010_extraordinary_fee_definitions";

const P1 = "10000000-0000-4000-8000-000000000001";
const P2 = "10000000-0000-4000-8000-000000000002";
const A = "20000000-0000-4000-8000-000000000001";
const B = "20000000-0000-4000-8000-000000000002";
const C = "20000000-0000-4000-8000-000000000003";
const ADMIN = "90000000-0000-4000-8000-000000000001";

function migrationsBefore(tag: string): string {
  const dir = mkdtempSync(join(tmpdir(), "kopro-migrations-"));
  cpSync(MIGRATIONS_FOLDER, dir, { recursive: true });
  const journalPath = join(dir, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { tag: string }[] };
  const index = journal.entries.findIndex((e) => e.tag === tag);
  if (index < 0) throw new Error(`No existe la migración ${tag}.`);
  writeFileSync(journalPath, JSON.stringify({ ...journal, entries: journal.entries.slice(0, index) }));
  return dir;
}

const statements = readFileSync(join(MIGRATIONS_FOLDER, `${TARGET}.sql`), "utf8")
  .split("--> statement-breakpoint")
  .map((s) => s.trim())
  .filter(Boolean);

let t: TestDb;
let oldMigrations: string;
const rows = async <T>(statement: string) => (await t.sql.query<T>(statement)).rows;

beforeAll(async () => {
  oldMigrations = migrationsBefore(TARGET);
  t = await createTestDb({ migrationsFolder: oldMigrations });
  const fee = (project: string, lot: string, period: string, kind: string, amount: number, ref: string, at: string) =>
    `(uuid(), '${project}', '${lot}', '${period}', '${kind}', ${amount}, '${ref}', '${ADMIN}', '${at}')`;
  await t.sql.exec(`
    insert into projects (id, name, nit) values ('${P1}', 'Uno', '900000001'), ('${P2}', 'Dos', '900000002');
    insert into users (id, name, email) values ('${ADMIN}', 'Admin', 'admin@demo.test');
    insert into lots (id, project_id, block_number, lot_number, area_m2, location, status) values
      ('${A}', '${P1}', '1', '1', 100, 'corner', 'sold'), ('${B}', '${P1}', '1', '2', 100, 'corner', 'sold'),
      ('${C}', '${P2}', '1', '1', 100, 'corner', 'sold');
    insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by, created_at) values
      ${[
        // Diciembre, $100.000, Acta 13: A y B. A la tiene dos veces (se generó dos veces).
        fee(P1, A, "2026-12-01", "extraordinary", 100_000, "Acta 13", "2026-12-01 10:00:00"),
        fee(P1, B, "2026-12-01", "extraordinary", 100_000, "Acta 13", "2026-12-01 10:00:00"),
        fee(P1, A, "2026-12-01", "extraordinary", 100_000, "Acta 13", "2026-12-02 10:00:00"),
        // Mismo mes y valor, otra acta: otra definición.
        fee(P1, B, "2026-12-01", "extraordinary", 100_000, "Acta 14", "2026-12-03 10:00:00"),
        // Mismo mes y acta, otro valor: otra definición.
        fee(P1, A, "2026-12-01", "extraordinary", 50_000, "Acta 13", "2026-12-04 10:00:00"),
        // Otro proyecto con los mismos datos: la suya.
        fee(P2, C, "2026-12-01", "extraordinary", 100_000, "Acta 13", "2026-12-01 11:00:00"),
        // Ordinarias y multas no cambian.
        fee(P1, A, "2026-12-01", "ordinary", 348_000, "Acta 12", "2026-12-01 09:00:00"),
      ].join(",\n")};
    insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, reason, created_by) values
      (uuid(), '${P1}', '${A}', '2026-12-01', 'fine', 20000, 'Consejo 1', 'Ruido', '${ADMIN}');
  `);
  // Falla a mitad: corre hasta quitar el trigger de UPDATE de `fees` (incluido) y se detiene.
  const stop = statements.findIndex((s) => s.includes("DROP TRIGGER IF EXISTS `fees_no_update`"));
  expect(stop).toBeGreaterThan(0);
  for (const statement of statements.slice(0, stop + 1)) await t.sql.exec(statement);
  // Se vuelve a correr completa, como lo hace `drizzle-kit migrate` (no la marcó como aplicada).
  await migrate(t.db, { migrationsFolder: MIGRATIONS_FOLDER });
}, 180_000);

afterAll(async () => {
  await t?.dispose();
  if (oldMigrations) rmSync(oldMigrations, { recursive: true, force: true });
});

type Definition = { id: string; project_id: string; amount: number; note: string; assembly_reference: string; fees: number };
const definitions = () =>
  rows<Definition>(`
    select d.id, d.project_id, d.amount, d.note, d.assembly_reference,
      (select count(*) from fees f where f.extraordinary_fee_id = d.id) as fees
    from extraordinary_fees d order by d.project_id, d.amount desc, d.assembly_reference, fees desc`);

describe("migración de las extraordinarias existentes", () => {
  it("agrupa por proyecto, periodo, valor y acta; la repetida en un lote va a otra definición", async () => {
    expect((await definitions()).map((d) => ({ ...d, id: undefined }))).toEqual([
      { project_id: P1, amount: 100_000, note: "Acta de asamblea: Acta 13", assembly_reference: "Acta 13", fees: 2 },
      { project_id: P1, amount: 100_000, note: "Acta de asamblea: Acta 13", assembly_reference: "Acta 13", fees: 1 },
      { project_id: P1, amount: 100_000, note: "Acta de asamblea: Acta 14", assembly_reference: "Acta 14", fees: 1 },
      { project_id: P1, amount: 50_000, note: "Acta de asamblea: Acta 13", assembly_reference: "Acta 13", fees: 1 },
      { project_id: P2, amount: 100_000, note: "Acta de asamblea: Acta 13", assembly_reference: "Acta 13", fees: 1 },
    ]);
    // Toda extraordinaria quedó enlazada, a una definición de su proyecto y su periodo; las demás, no.
    expect(
      await rows(`select f.kind, count(*) as n, sum(d.id is not null and d.project_id = f.project_id and d.period = f.period) as ok
        from fees f left join extraordinary_fees d on d.id = f.extraordinary_fee_id group by f.kind order by f.kind`),
    ).toEqual([
      { kind: "ordinary", n: 1, ok: "0" },
      { kind: "extraordinary", n: 6, ok: "6" },
      { kind: "fine", n: 1, ok: "0" },
    ]);
  });

  it("la cuota más antigua del lote repetido va a la definición con más lotes", async () => {
    const [first] = await rows<{ extraordinary_fee_id: string }>(
      `select extraordinary_fee_id from fees where lot_id = '${A}' and kind = 'extraordinary' and amount = 100000 order by created_at limit 1`,
    );
    const [b] = await rows<{ extraordinary_fee_id: string }>(
      `select extraordinary_fee_id from fees where lot_id = '${B}' and assembly_reference = 'Acta 13'`,
    );
    expect(first?.extraordinary_fee_id).toBe(b?.extraordinary_fee_id);
  });

  it("vuelve a dejar `fees` inmutable, con el mismo trigger de antes", async () => {
    const [trigger] = await rows<{ statement: string }>(
      `select action_statement as statement from information_schema.triggers
       where trigger_schema = database() and trigger_name = 'fees_no_update'`,
    );
    expect(trigger?.statement).toBe(
      "SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'La tabla fees es inmutable: UPDATE no está permitido. Registra un ajuste.'",
    );
    await expect(t.sql.exec(`update fees set amount = amount`)).rejects.toThrow(/La tabla fees es inmutable: UPDATE/);
  });

  it("repetirla otra vez no cambia nada", async () => {
    const before = await definitions();
    for (const statement of statements) await t.sql.exec(statement);
    expect(await definitions()).toEqual(before);
    expect(await rows(`select count(*) as n from fees where kind = 'extraordinary' and extraordinary_fee_id is null`)).toEqual([
      { n: 0 },
    ]);
  });

  it("después exige la definición en toda extraordinaria nueva y deja el acta vacía", async () => {
    await expect(
      t.sql.exec(`insert into fees (id, project_id, lot_id, period, kind, amount, created_by)
        values (uuid(), '${P1}', '${A}', '2027-01-01', 'extraordinary', 1000, '${ADMIN}')`),
    ).rejects.toThrow(/fees_extraordinary_definition/);
    // Una ordinaria sin acta crea su definición del mes, también sin acta.
    await t.sql.exec(`insert into fees (id, project_id, lot_id, period, kind, amount, created_by)
      values (uuid(), '${P1}', '${A}', '2027-01-01', 'ordinary', 1000, '${ADMIN}')`);
    expect(await rows(`select assembly_reference from fee_months where period = '2027-01-01'`)).toEqual([
      { assembly_reference: null },
    ]);
  });
});
