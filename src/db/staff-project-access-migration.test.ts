import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { migrate } from "drizzle-orm/mysql2/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestDb, MIGRATIONS_FOLDER, type TestDb } from "@/test/mariadb";

/*
 * La migración 0004 pasa del proyecto fijo de `staff_members.project_id` a
 * `staff_project_access`. Se prueba con datos del esquema anterior: se aplican
 * las migraciones hasta la 0003, se siembra y luego se aplica el resto.
 */

const TARGET = "0004_staff_project_access";

const P1 = "10000000-0000-4000-8000-000000000001";
const P2 = "10000000-0000-4000-8000-000000000002";
const ADMIN = "90000000-0000-4000-8000-000000000001";
const ACCOUNTANT = "90000000-0000-4000-8000-000000000002";
const DISABLED = "90000000-0000-4000-8000-000000000003";
const SUPERADMIN = "90000000-0000-4000-8000-000000000004";

/** Copia de las migraciones sin la 0004 (ni las posteriores). */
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

let t: TestDb;
let oldMigrations: string;

beforeAll(async () => {
  oldMigrations = migrationsBefore(TARGET);
  t = await createTestDb({ migrationsFolder: oldMigrations });
  await t.sql.exec(`
    insert into projects (id, name, nit, status) values
      ('${P1}', 'Uno', '900000001', 'active'), ('${P2}', 'Dos', '900000002', 'inactive');
    insert into users (id, name, email) values
      ('${ADMIN}', 'Ana', 'ana@demo.test'), ('${ACCOUNTANT}', 'Carlos', 'carlos@demo.test'),
      ('${DISABLED}', 'Dora', 'dora@demo.test'), ('${SUPERADMIN}', 'Sara', 'sara@demo.test');
    insert into staff_members (user_id, role, project_id, active_project_id, status, created_at) values
      ('${ADMIN}', 'admin', '${P1}', null, 'active', '2026-01-02 03:04:05.000'),
      ('${ACCOUNTANT}', 'contador', '${P2}', null, 'invited', '2026-02-03 04:05:06.000'),
      ('${DISABLED}', 'consejo', '${P1}', null, 'disabled', '2026-03-04 05:06:07.000'),
      ('${SUPERADMIN}', 'superadmin', null, '${P2}', 'active', '2026-04-05 06:07:08.000');
  `);
  await migrate(t.db, { migrationsFolder: MIGRATIONS_FOLDER });
}, 120_000);

afterAll(async () => {
  await t?.dispose();
  if (oldMigrations) rmSync(oldMigrations, { recursive: true, force: true });
});

describe(`migración ${TARGET}`, () => {
  it("copia el proyecto de cada usuario como acceso, sin perder ninguno (también desactivados, invitados y proyectos inactivos)", async () => {
    const { rows } = await t.sql.query<{ user_id: string; project_id: string; created_at: Date }>(
      `select user_id, project_id, created_at from staff_project_access order by user_id`,
    );
    expect(rows.map((r) => [r.user_id, r.project_id])).toEqual([
      [ADMIN, P1],
      [ACCOUNTANT, P2],
      [DISABLED, P1],
    ]);
    // Conserva la fecha en que el usuario recibió el acceso.
    expect(new Date(rows[0]!.created_at).getUTCFullYear()).toBe(2026);
  });

  it("el superadmin no recibe filas y conserva su proyecto activo", async () => {
    const { rows } = await t.sql.query<{ n: number }>(
      `select count(*) as n from staff_project_access where user_id = ?`,
      [SUPERADMIN],
    );
    expect(Number(rows[0]?.n)).toBe(0);
    const active = await t.sql.query<{ active_project_id: string | null }>(
      `select active_project_id from staff_members where user_id = ?`,
      [SUPERADMIN],
    );
    expect(active.rows).toEqual([{ active_project_id: P2 }]);
  });

  it("el proyecto que tenían queda como el último elegido; el rol y el estado no cambian", async () => {
    const { rows } = await t.sql.query<{ user_id: string; role: string; status: string; active_project_id: string }>(
      `select user_id, role, status, active_project_id from staff_members where role <> 'superadmin' order by user_id`,
    );
    expect(rows).toEqual([
      { user_id: ADMIN, role: "admin", status: "active", active_project_id: P1 },
      { user_id: ACCOUNTANT, role: "contador", status: "invited", active_project_id: P2 },
      { user_id: DISABLED, role: "consejo", status: "disabled", active_project_id: P1 },
    ]);
  });

  it("quita la columna project_id de staff_members", async () => {
    const { rows } = await t.sql.query<{ n: number }>(
      `select count(*) as n from information_schema.columns
       where table_schema = database() and table_name = 'staff_members' and column_name = 'project_id'`,
    );
    expect(Number(rows[0]?.n)).toBe(0);
  });

  it("restricciones: único por usuario + proyecto y llaves foráneas", async () => {
    await expect(
      t.sql.exec(`insert into staff_project_access (user_id, project_id) values ('${ADMIN}', '${P1}')`),
    ).rejects.toThrow(/Duplicate/);
    await expect(
      t.sql.exec(
        `insert into staff_project_access (user_id, project_id) values ('${ADMIN}', '10000000-0000-4000-8000-000000000099')`,
      ),
    ).rejects.toThrow(/foreign key/i);
    await expect(
      t.sql.exec(
        `insert into staff_project_access (user_id, project_id) values ('90000000-0000-4000-8000-000000000099', '${P1}')`,
      ),
    ).rejects.toThrow(/foreign key/i);
  });
});
