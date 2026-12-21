import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

import { createTestDb } from "@/test/pglite";

import { hashDocument } from "./crypto";
import type { LoginDeps } from "./login-attempts";
import { authenticateResident, recordResidentLogin } from "./resident-login";

const SECRET = "d".repeat(32);
const P1 = "10000000-0000-4000-8000-000000000001";
const P2 = "10000000-0000-4000-8000-000000000002";
const MISSING = "10000000-0000-4000-8000-000000000099";
const L1 = "20000000-0000-4000-8000-000000000001"; // P1, manzana 4, lote 12
const L2 = "20000000-0000-4000-8000-000000000002"; // P1, manzana B, lote 1
const L3 = "20000000-0000-4000-8000-000000000003"; // P2, manzana 4, lote 12
const L4 = "20000000-0000-4000-8000-000000000004"; // P1, manzana 4, lote 13 (Pedro)
const L5 = "20000000-0000-4000-8000-000000000005"; // P2, manzana 4, lote 13 (Pedro)
const R1 = "30000000-0000-4000-8000-000000000001"; // Laura, P1
const R2 = "30000000-0000-4000-8000-000000000002"; // Pedro, P1
const R3 = "30000000-0000-4000-8000-000000000003"; // Pedro, P2 (misma cédula)
const AUTH_USER = "90000000-0000-4000-8000-000000000001";
const IP = "190.0.0.1";

const laura = { projectId: P1, blockNumber: "4", lotNumber: "12", cedula: "1020304050" };
const pedro = { ...laura, lotNumber: "13", cedula: "79000111" };
const wrong = { ...laura, cedula: "11111111" };

let pg: PGlite;
let deps: LoginDeps;
let clock: Date;

const advanceMinutes = (n: number) => {
  clock = new Date(clock.getTime() + n * 60_000);
};

async function countRows(table: string): Promise<number> {
  const r = await pg.query<{ n: number }>(`select count(*)::int as n from ${table}`);
  return r.rows[0]?.n ?? 0;
}

beforeEach(async () => {
  const test = await createTestDb();
  pg = test.pg;
  clock = new Date("2026-12-17T15:00:00Z");
  deps = {
    db: test.db,
    secret: SECRET,
    limits: { windowMinutes: 15, maxPerIp: 6, maxPerTarget: 3 },
    now: () => clock,
  };
  const h = (c: string) => hashDocument(SECRET, c);
  await pg.exec(`
    insert into auth.users (id) values ('${AUTH_USER}');
    insert into projects (id, name, nit) values ('${P1}', 'Proyecto A', '900123456'), ('${P2}', 'Proyecto B', '900654321');
    insert into lots (id, project_id, block_number, lot_number, area_m2, location) values
      ('${L1}', '${P1}', '4', '12', 120.5, 'corner'),
      ('${L2}', '${P1}', 'B', '1', 98, 'middle'),
      ('${L3}', '${P2}', '4', '12', 100, 'middle'),
      ('${L4}', '${P1}', '4', '13', 90, 'middle'),
      ('${L5}', '${P2}', '4', '13', 90, 'middle');
    insert into residents (id, project_id, full_name, document_hash, document_last4, phone) values
      ('${R1}', '${P1}', 'Laura Gómez', '${h(laura.cedula)}', '4050', '+573001234567'),
      ('${R2}', '${P1}', 'Pedro Ruiz', '${h(pedro.cedula)}', '0111', '+573007654321'),
      ('${R3}', '${P2}', 'Pedro Ruiz', '${h(pedro.cedula)}', '0111', '+573007654321');
    insert into lot_residents (project_id, lot_id, resident_id, relation) values
      ('${P1}', '${L1}', '${R1}', 'owner'), ('${P1}', '${L2}', '${R1}', 'owner'),
      ('${P1}', '${L4}', '${R2}', 'tenant'), ('${P2}', '${L3}', '${R3}', 'owner'),
      ('${P2}', '${L5}', '${R3}', 'owner');
  `);
});

describe("authenticateResident", () => {
  it.each([
    { projectId: P1, residentId: R2, lotId: L4 },
    { projectId: P2, residentId: R3, lotId: L5 },
  ])("misma manzana, lote y cédula en dos proyectos: entra solo al elegido ($projectId)", async (t) => {
    expect(await authenticateResident(deps, { ...pedro, projectId: t.projectId }, IP)).toEqual(t);
  });

  it("no encuentra en un proyecto a quien solo existe en otro (project_id manipulado)", async () => {
    expect(await authenticateResident(deps, { ...laura, projectId: P2 }, IP)).toBeNull();
  });

  it("rechaza un proyecto inactivo o inexistente", async () => {
    await pg.exec(`update projects set status = 'inactive' where id = '${P1}'`);
    expect(await authenticateResident(deps, laura, IP)).toBeNull();
    expect(await authenticateResident(deps, { ...laura, projectId: MISSING }, IP)).toBeNull();
  });

  it("rechaza una cédula incorrecta o de otro lote", async () => {
    expect(await authenticateResident(deps, wrong, IP)).toBeNull();
    const pedroInLaurasLot = { ...pedro, blockNumber: "B", lotNumber: "1" };
    expect(await authenticateResident(deps, pedroInLaurasLot, IP)).toBeNull();
  });
});

describe("límite de intentos", () => {
  it("bloquea el lote tras el máximo de fallos, aunque cambie la IP y luego acierte", async () => {
    for (let i = 0; i < 3; i++) await authenticateResident(deps, wrong, `190.0.0.${i}`);
    expect(await authenticateResident(deps, laura, "190.0.0.9")).toBeNull();
    // Otro lote sigue disponible.
    expect(
      await authenticateResident(deps, { ...laura, blockNumber: "B", lotNumber: "1" }, "190.0.0.9"),
    ).not.toBeNull();
  });

  it("bloquea la IP tras el máximo de fallos, aunque cambie de lote", async () => {
    for (let i = 1; i <= 6; i++) await authenticateResident(deps, { ...wrong, lotNumber: `${i}` }, IP);
    expect(await authenticateResident(deps, laura, IP)).toBeNull();
    expect(await authenticateResident(deps, laura, "190.0.0.9")).not.toBeNull();
  });

  it("permite de nuevo al pasar la ventana y borra los intentos vencidos", async () => {
    for (let i = 0; i < 3; i++) await authenticateResident(deps, wrong, IP);
    advanceMinutes(14);
    expect(await authenticateResident(deps, laura, IP)).toBeNull();
    advanceMinutes(1);
    expect(await authenticateResident(deps, laura, IP)).not.toBeNull();
    expect(await countRows("login_attempts")).toBe(0);
  });

  it("un ingreso correcto no cuenta como fallo ni reinicia los anteriores", async () => {
    await authenticateResident(deps, wrong, IP);
    await authenticateResident(deps, wrong, IP);
    for (let i = 0; i < 5; i++) expect(await authenticateResident(deps, laura, IP)).not.toBeNull();
    await authenticateResident(deps, wrong, IP);
    expect(await authenticateResident(deps, laura, IP)).toBeNull();
  });

  it("respeta el máximo con intentos en paralelo", async () => {
    await Promise.all(Array.from({ length: 10 }, () => authenticateResident(deps, wrong, IP)));
    expect(await countRows("login_attempts where scope = 'resident_lot'")).toBe(3);
  });

  it("no guarda la IP, el lote ni la cédula en claro", async () => {
    await authenticateResident(deps, wrong, IP);
    const r = await pg.query(`select * from login_attempts`);
    const dump = JSON.stringify(r.rows);
    for (const value of [IP, wrong.cedula, P1]) expect(dump).not.toContain(value);
  });
});

describe("recordResidentLogin", () => {
  const input = () => ({
    projectId: P1,
    residentId: R1,
    lotId: L1,
    authUserId: AUTH_USER,
    now: clock,
  });

  it("vincula el usuario, registra la autorización de datos y audita sin datos personales", async () => {
    await recordResidentLogin(deps.db, input());
    const r = await pg.query<{ auth_user_id: string; data_consent_version: string; at: Date }>(
      `select auth_user_id, data_consent_version, data_consent_at as at from residents where id = $1`,
      [R1],
    );
    expect(r.rows[0]).toMatchObject({ auth_user_id: AUTH_USER, data_consent_version: "ingreso-v1" });
    expect(r.rows[0]?.at.getTime()).toBe(clock.getTime());

    const audit = await pg.query<{ action: string; actor_user_id: string }>(
      `select * from audit_log order by action`,
    );
    expect(audit.rows.map((a) => a.action)).toEqual(["auth.login", "resident.updated"]);
    expect(audit.rows.every((a) => a.actor_user_id === AUTH_USER)).toBe(true);
    expect(JSON.stringify(audit.rows)).not.toContain(laura.cedula);
  });

  it("en ingresos siguientes no reescribe la autorización", async () => {
    await recordResidentLogin(deps.db, input());
    const first = clock.getTime();
    advanceMinutes(60);
    await recordResidentLogin(deps.db, input());
    const r = await pg.query<{ at: Date }>(
      `select data_consent_at as at from residents where id = $1`,
      [R1],
    );
    expect(r.rows[0]?.at.getTime()).toBe(first);
    expect(await countRows(`audit_log where action = 'resident.updated'`)).toBe(1);
    expect(await countRows(`audit_log where action = 'auth.login'`)).toBe(2);
  });

  it("no acepta un lote ajeno ni un residente de otro proyecto", async () => {
    await expect(recordResidentLogin(deps.db, { ...input(), lotId: L3 })).rejects.toThrow(
      /ya no está asociado/,
    );
    await expect(recordResidentLogin(deps.db, { ...input(), projectId: P2 })).rejects.toThrow(
      /no existe/,
    );
  });
});
