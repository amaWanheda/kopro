import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { migrate } from "drizzle-orm/mysql2/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestDb, MIGRATIONS_FOLDER, type TestDb } from "@/test/mariadb";

/*
 * La migración 0005 guarda en cada comprobante la manzana y el lote que tenía
 * su lote al emitirse. Se prueba con datos del esquema anterior: se aplican las
 * migraciones hasta la 0004, se siembra y luego se aplica el resto.
 */

const TARGET = "0005_receipts_lot_snapshot";

const P1 = "10000000-0000-4000-8000-000000000001";
const P2 = "10000000-0000-4000-8000-000000000002";
/** Renumerado dos veces: 4-12 → 5-1 (15/11) → 6-1 (01/12). */
const RENAMED = "20000000-0000-4000-8000-000000000001";
/** Sin cambios en la bitácora. */
const UNTOUCHED = "20000000-0000-4000-8000-000000000002";
/** De otro proyecto: su bitácora no se mezcla. */
const OTHER = "20000000-0000-4000-8000-000000000003";
const RES = "30000000-0000-4000-8000-000000000001";
const RES_P2 = "30000000-0000-4000-8000-000000000002";

/** Copia de las migraciones sin la `tag` (ni las posteriores). */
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

/** Pago de `lotId` con su comprobante `n`, emitido en `issuedAt` (esquema anterior: sin manzana ni lote). */
function paymentWithReceipt(projectId: string, lotId: string, residentId: string, n: number, issuedAt: string): string {
  const intent = `50000000-0000-4000-8000-00000000000${n}`;
  const payment = `60000000-0000-4000-8000-00000000000${n}`;
  return `
    insert into payment_intents (id, project_id, lot_id, resident_id, provider, reference, amount, status, provider_transaction_id, finalized_at, created_at, expires_at) values
      ('${intent}', '${projectId}', '${lotId}', '${residentId}', 'wompi', 'KP-${n}', 1000, 'approved', 'tx-${n}', '${issuedAt}', '${issuedAt}', '${issuedAt}' + interval 30 minute);
    insert into payments (id, project_id, lot_id, intent_id, provider, provider_transaction_id, payment_method, amount, paid_at) values
      ('${payment}', '${projectId}', '${lotId}', '${intent}', 'wompi', 'tx-${n}', 'PSE', 1000, '${issuedAt}');
    insert into receipts (id, project_id, payment_id, number, issued_at) values
      (uuid(), '${projectId}', '${payment}', ${n}, '${issuedAt}');
  `;
}

function lotUpdated(projectId: string, lotId: string, at: string, before: string, after: string, action = "lot.updated") {
  const json = (key: string) => {
    const [block, lot] = key.split("-");
    return `'{"blockNumber":"${block}","lotNumber":"${lot}","areaM2":"100.00","location":"corner","status":"sold"}'`;
  };
  return `insert into audit_log (id, project_id, actor_type, action, entity_type, entity_id, \`before\`, \`after\`, created_at) values
    (uuid(), '${projectId}', 'system', '${action}', 'lot', '${lotId}', ${json(before)}, ${json(after)}, '${at}');`;
}

let t: TestDb;
let oldMigrations: string;

beforeAll(async () => {
  oldMigrations = migrationsBefore(TARGET);
  t = await createTestDb({ migrationsFolder: oldMigrations });
  await t.sql.exec(`
    insert into projects (id, name, nit) values ('${P1}', 'Uno', '900000001'), ('${P2}', 'Dos', '900000002');
    insert into lots (id, project_id, block_number, lot_number, area_m2, location, status) values
      ('${RENAMED}', '${P1}', '6', '1', 100, 'corner', 'sold'),
      ('${UNTOUCHED}', '${P1}', '7', '7', 100, 'corner', 'sold'),
      ('${OTHER}', '${P2}', '9', '9', 100, 'corner', 'sold');
    insert into residents (id, project_id, full_name, document_hash, document_last4) values
      ('${RES}', '${P1}', 'Laura', '${"a".repeat(64)}', '4050'),
      ('${RES_P2}', '${P2}', 'Pedro', '${"b".repeat(64)}', '7788');
    ${paymentWithReceipt(P1, RENAMED, RES, 1, "2026-11-01 12:00:00.000")}
    ${paymentWithReceipt(P1, RENAMED, RES, 2, "2026-11-20 12:00:00.000")}
    ${paymentWithReceipt(P1, RENAMED, RES, 3, "2026-12-10 12:00:00.000")}
    ${paymentWithReceipt(P1, UNTOUCHED, RES, 4, "2026-11-01 12:00:00.000")}
    ${paymentWithReceipt(P2, OTHER, RES_P2, 5, "2026-11-01 12:00:00.000")}
    ${lotUpdated(P1, RENAMED, "2026-10-01 12:00:00.000", "3-3", "4-12")}
    ${lotUpdated(P1, RENAMED, "2026-11-15 12:00:00.000", "4-12", "5-1")}
    ${lotUpdated(P1, RENAMED, "2026-12-01 12:00:00.000", "5-1", "6-1")}
    ${lotUpdated(P1, RENAMED, "2026-11-02 12:00:00.000", "8-8", "8-8", "lot.assigned")}
    ${lotUpdated(P1, UNTOUCHED, "2026-10-01 12:00:00.000", "2-2", "7-7")}
    ${lotUpdated(P2, RENAMED, "2026-11-02 12:00:00.000", "8-8", "8-8")}
  `);
  await migrate(t.db, { migrationsFolder: MIGRATIONS_FOLDER });
}, 120_000);

afterAll(async () => {
  await t?.dispose();
  if (oldMigrations) rmSync(oldMigrations, { recursive: true, force: true });
});

const receiptLots = async () =>
  (
    await t.sql.query<{ number: number; block_number: string; lot_number: string }>(
      `select number, block_number, lot_number from receipts order by number`,
    )
  ).rows.map((r) => [Number(r.number), `${r.block_number}-${r.lot_number}`]);

describe(`migración ${TARGET}`, () => {
  it("rellena con el `before` del primer cambio posterior a la emisión, o con los valores actuales", async () => {
    expect(await receiptLots()).toEqual([
      // Antes del 15/11 era 4-12 (ignora el lot.assigned y el cambio de otro proyecto).
      [1, "4-12"],
      // Entre el 15/11 y el 01/12 era 5-1.
      [2, "5-1"],
      // Sin cambios posteriores: los actuales.
      [3, "6-1"],
      // Solo un cambio anterior a la emisión: los actuales.
      [4, "7-7"],
      [5, "9-9"],
    ]);
  });

  it("las columnas quedan NOT NULL y con el formato de los lotes", async () => {
    const { rows } = await t.sql.query<{ column_name: string; is_nullable: string }>(
      `select column_name, is_nullable from information_schema.columns
       where table_schema = database() and table_name = 'receipts' and column_name in ('block_number', 'lot_number')
       order by column_name`,
    );
    expect(rows.map((r) => [r.column_name, r.is_nullable])).toEqual([
      ["block_number", "NO"],
      ["lot_number", "NO"],
    ]);
    await expect(
      t.sql.exec(`insert into receipts (id, project_id, payment_id, number, block_number, lot_number)
        values (uuid(), '${P1}', '60000000-0000-4000-8000-000000000001', 99, '04', '12')`),
    ).rejects.toThrow(/receipts_block_number_format/);
  });

  it("después, UPDATE y DELETE sobre receipts siguen rechazados", async () => {
    await expect(t.sql.exec(`update receipts set block_number = '1'`)).rejects.toThrow(
      /La tabla receipts es inmutable: UPDATE/,
    );
    await expect(t.sql.exec(`delete from receipts`)).rejects.toThrow(/La tabla receipts es inmutable: DELETE/);
    expect(await receiptLots()).toHaveLength(5);
  });

  it("se puede repetir completa (si falla a mitad) sin cambiar el resultado", async () => {
    const statements = readFileSync(join(MIGRATIONS_FOLDER, `${TARGET}.sql`), "utf8").split("--> statement-breakpoint");
    for (const statement of statements) await t.sql.exec(statement);
    expect(await receiptLots()).toEqual([
      [1, "4-12"],
      [2, "5-1"],
      [3, "6-1"],
      [4, "7-7"],
      [5, "9-9"],
    ]);
    await expect(t.sql.exec(`update receipts set number = number`)).rejects.toThrow(/inmutable: UPDATE/);
  });
});
