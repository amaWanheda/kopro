import { beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN_CONSENT_VERSION, DATA_CONSENT_VERSION } from "@/config/auth";
import { sharedTestDb, type TestSql } from "@/test/mariadb";

import { openResidentDocument } from "../crypto/pii";

import { hashDocument } from "./crypto";
import type { LoginDeps } from "./login-attempts";
import { authenticateResident, recordResidentLogin } from "./resident-login";
import { hashSessionToken } from "./resident-sessions";

const shared = sharedTestDb();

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
const IP = "190.0.0.1";

const laura = { projectId: P1, blockNumber: "4", lotNumber: "12", cedula: "1020304050" };
const pedro = { ...laura, lotNumber: "13", cedula: "79000111" };
const wrong = { ...laura, cedula: "11111111" };

let sql: TestSql;
let deps: LoginDeps;
let clock: Date;

const advanceMinutes = (n: number) => {
  clock = new Date(clock.getTime() + n * 60_000);
};

async function countRows(table: string): Promise<number> {
  const r = await sql.query<{ n: number }>(`select count(*) as n from ${table}`);
  return r.rows[0]?.n ?? 0;
}

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  clock = new Date("2026-12-17T15:00:00Z");
  deps = {
    db: test.db,
    secret: SECRET,
    limits: { windowMinutes: 15, maxPerIp: 6, maxPerTarget: 3 },
    now: () => clock,
  };
  const h = (c: string) => hashDocument(SECRET, c);
  await sql.exec(`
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
    await sql.exec(`update projects set status = 'inactive' where id = '${P1}'`);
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
    const r = await sql.query(`select * from login_attempts`);
    const dump = JSON.stringify(r.rows);
    for (const value of [IP, wrong.cedula, P1]) expect(dump).not.toContain(value);
  });
});

describe("recordResidentLogin", () => {
  const input = () => ({
    projectId: P1,
    residentId: R1,
    lotId: L1,
    now: clock,
    limits: { maxHours: 168, idleMinutes: 480 },
  });

  it("abre la sesión y audita al residente sin datos personales", async () => {
    const { token, expiresAt, dataConsentAccepted } = await recordResidentLogin(deps.db, input());
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(expiresAt.getTime()).toBe(clock.getTime() + 168 * 3_600_000);
    expect(dataConsentAccepted).toBe(false);

    const sessions = await sql.query<Record<string, unknown>>(`select * from resident_sessions`);
    expect(sessions.rows).toEqual([
      expect.objectContaining({ project_id: P1, resident_id: R1, lot_id: L1, token_hash: hashSessionToken(token) }),
    ]);
    // El token solo vive en la cookie.
    expect(JSON.stringify(sessions.rows)).not.toContain(token);

    const audit = await sql.query<Record<string, unknown>>(`select * from audit_log order by action`);
    expect(audit.rows.map((a) => a.action)).toEqual(["auth.login"]);
    expect(audit.rows[0]).toMatchObject({ actor_type: "resident", actor_resident_id: R1, actor_user_id: null });
    expect(JSON.stringify(audit.rows)).not.toContain(laura.cedula);
    expect(JSON.stringify(audit.rows)).not.toContain(token);
  });

  it("guarda la cédula cifrada si aún no estaba, una sola vez y sin el valor en audit_log", async () => {
    const key = Buffer.alloc(32, 5);
    vi.stubEnv("PII_ENCRYPTION_KEY", key.toString("base64"));
    try {
      await recordResidentLogin(deps.db, { ...input(), cedula: laura.cedula });
      const stored = await sql.query<{ sealed: string }>("select document_encrypted as sealed from residents where id = ?", [R1]);
      const sealed = stored.rows[0]?.sealed ?? "";
      expect(sealed).toMatch(/^v1\./);
      expect(sealed).not.toContain(laura.cedula);
      expect(openResidentDocument({ projectId: P1, residentId: R1 }, sealed, new Map([[1, key]]))).toBe(laura.cedula);

      // El segundo ingreso no la vuelve a cifrar.
      await recordResidentLogin(deps.db, { ...input(), cedula: laura.cedula });
      const again = await sql.query<{ sealed: string }>("select document_encrypted as sealed from residents where id = ?", [R1]);
      expect(again.rows[0]?.sealed).toBe(sealed);

      const audit = await sql.query<Record<string, unknown>>(
        "select actor_type, actor_resident_id, `after` from audit_log where action = 'resident.document_encrypted'",
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0]).toMatchObject({ actor_type: "resident", actor_resident_id: R1 });
      expect(JSON.stringify(audit.rows)).not.toContain(laura.cedula);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("sin la llave PII el ingreso funciona igual y la cédula queda sin guardar", async () => {
    vi.stubEnv("PII_ENCRYPTION_KEY", "");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { token } = await recordResidentLogin(deps.db, { ...input(), cedula: laura.cedula });
      expect(token).toBeTruthy();
      const stored = await sql.query<{ sealed: string | null }>("select document_encrypted as sealed from residents where id = ?", [R1]);
      expect(stored.rows[0]?.sealed).toBeNull();
      expect(JSON.stringify(log.mock.calls)).not.toContain(laura.cedula);
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("abrir sesión no es autorizar: no toca la autorización de datos", async () => {
    const consent = async () =>
      (
        await sql.query<{ at: Date | null; v: string | null; ch: string | null }>(
          `select data_consent_at as at, data_consent_version as v, data_consent_channel as ch from residents where id = ?`,
          [R1],
        )
      ).rows[0];

    await recordResidentLogin(deps.db, input());
    expect(await consent()).toEqual({ at: null, v: null, ch: null });

    // Con una autorización anterior (de la versión vieja o de la administración), tampoco.
    for (const [version, channel] of [["ingreso-v1", "portal"], [ADMIN_CONSENT_VERSION, "paper"]] as const) {
      await sql.exec(
        `update residents set data_consent_at = '2026-01-01 00:00:00', data_consent_version = '${version}', data_consent_channel = '${channel}' where id = '${R1}'`,
      );
      const { dataConsentAccepted } = await recordResidentLogin(deps.db, input());
      expect(dataConsentAccepted).toBe(false);
      expect(await consent()).toMatchObject({ v: version, ch: channel });
    }

    // Con la vigente, avisa que ya la aceptó.
    await sql.exec(`update residents set data_consent_version = '${DATA_CONSENT_VERSION}', data_consent_channel = 'portal' where id = '${R1}'`);
    expect((await recordResidentLogin(deps.db, input())).dataConsentAccepted).toBe(true);

    expect(await countRows(`audit_log where action = 'resident.updated'`)).toBe(0);
    expect(await countRows(`audit_log where action = 'auth.login'`)).toBe(4);
  });

  it("no acepta un lote ajeno ni un residente de otro proyecto", async () => {
    await expect(recordResidentLogin(deps.db, { ...input(), lotId: L3 })).rejects.toThrow(
      /ya no está asociado/,
    );
    await expect(recordResidentLogin(deps.db, { ...input(), projectId: P2 })).rejects.toThrow(
      /no existe/,
    );
    expect(await countRows("resident_sessions")).toBe(0);
  });
});
