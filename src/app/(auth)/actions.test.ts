import { beforeEach, describe, expect, it, vi } from "vitest";

import { DATA_CONSENT_VERSION, LAST_PROJECT_COOKIE, LOGIN_ERROR } from "@/config/auth";
import { RESIDENT_SESSION_COOKIE } from "@/server/auth/cookie-options";
import { hashDocument } from "@/server/auth/crypto";
import type { LoginDeps } from "@/server/auth/login-attempts";
import { sharedTestDb } from "@/test/mariadb";

import { residentLoginAction, signOutAction } from "./actions";

const mocks = vi.hoisted(() => ({
  db: null as unknown,
  cookies: new Map<string, string>(),
  getLoginDeps: vi.fn(),
  logLoginFailure: vi.fn(),
}));

vi.mock("@/db/client", () => ({ getDb: () => mocks.db }));
vi.mock("next/cache", () => ({ io: async () => {} }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (mocks.cookies.has(name) ? { name, value: mocks.cookies.get(name) } : undefined),
    set: (name: string, value: string) => void mocks.cookies.set(name, value),
    delete: ({ name }: { name: string }) => void mocks.cookies.delete(name),
  }),
  headers: async () => new Headers({ "x-forwarded-for": "190.0.0.1, 10.0.0.1" }),
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock("@/server/auth/login-service", () => ({
  getLoginDeps: mocks.getLoginDeps,
  logLoginFailure: mocks.logLoginFailure,
}));

const SECRET = "s".repeat(32);
const A = "10000000-0000-4000-8000-000000000001";
const B = "10000000-0000-4000-8000-000000000002";
const INACTIVE = "10000000-0000-4000-8000-000000000003";
const MISSING = "10000000-0000-4000-8000-000000000099";
const LOT = "20000000-0000-4000-8000-000000000001";
const RESIDENT = "30000000-0000-4000-8000-000000000001";
const VALID = { projectId: A, blockNumber: "4", lotNumber: "12", cedula: "79000111" };

const testDb = sharedTestDb();
let sql: Awaited<ReturnType<typeof testDb.fresh>>["sql"];

const sessionRows = async () => (await sql.query<{ resident_id: string }>(`select resident_id from resident_sessions`)).rows;

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.cookies.clear();
  const fresh = await testDb.fresh();
  sql = fresh.sql;
  const { db } = fresh;
  mocks.db = db;
  const deps: LoginDeps = {
    db,
    secret: SECRET,
    limits: { windowMinutes: 15, maxPerIp: 20, maxPerTarget: 3 },
    now: () => new Date(),
  };
  mocks.getLoginDeps.mockReturnValue(deps);
  await sql.exec(`
    insert into projects (id, name, nit, status) values
      ('${A}', 'A', '900000001', 'active'), ('${B}', 'B', '900000002', 'active'), ('${INACTIVE}', 'C', '900000003', 'inactive');
    insert into lots (id, project_id, block_number, lot_number, area_m2, location)
      values ('${LOT}', '${A}', '4', '12', 100, 'middle');
    insert into residents (id, project_id, full_name, document_hash, document_last4, phone)
      values ('${RESIDENT}', '${A}', 'Pedro Ruiz', '${hashDocument(SECRET, VALID.cedula)}', '0111', '+573007654321');
    insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${A}', '${LOT}', '${RESIDENT}', 'owner');
  `);
});

describe("residentLoginAction", () => {
  it("abre la sesión con el proyecto validado y lo recuerda", async () => {
    // Sin la autorización vigente, va a la pantalla de autorización.
    await expect(residentLoginAction(VALID)).rejects.toThrow("redirect:/autorizacion");
    expect(await sessionRows()).toEqual([{ resident_id: RESIDENT }]);
    expect(mocks.cookies.get(RESIDENT_SESSION_COOKIE)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(mocks.cookies.get(LAST_PROJECT_COOKIE)).toBe(A);
  });

  it("con la autorización vigente ya aceptada, va directo al portal", async () => {
    await sql.exec(
      `update residents set data_consent_at = now(), data_consent_version = '${DATA_CONSENT_VERSION}', data_consent_channel = 'portal'`,
    );
    await expect(residentLoginAction(VALID)).rejects.toThrow("redirect:/portal");
    expect(await sessionRows()).toEqual([{ resident_id: RESIDENT }]);
  });

  it("cerrar sesión revoca la sesión en la base y quita la cookie", async () => {
    await expect(residentLoginAction(VALID)).rejects.toThrow("redirect:/autorizacion");
    await expect(signOutAction()).rejects.toThrow("redirect:/");
    expect(await sessionRows()).toEqual([]);
    expect(mocks.cookies.has(RESIDENT_SESSION_COOKIE)).toBe(false);
  });

  it("devuelve el mismo mensaje ante cualquier fallo", async () => {
    for (const input of [
      { ...VALID, cedula: "11111111" },
      { ...VALID, lotNumber: "99" },
      { ...VALID, projectId: B },
      { ...VALID, projectId: INACTIVE },
      { ...VALID, projectId: MISSING },
      { ...VALID, projectId: "x' or '1'='1" },
      null,
    ]) {
      expect(await residentLoginAction(input)).toEqual({ error: LOGIN_ERROR });
    }
    expect(await sessionRows()).toEqual([]);
    expect(mocks.cookies.has(RESIDENT_SESSION_COOKIE)).toBe(false);
    // Un error interno (p. ej. la base caída) da el mismo mensaje y no abre sesión.
    mocks.getLoginDeps.mockImplementationOnce(() => {
      throw new Error("caída");
    });
    expect(await residentLoginAction(VALID)).toEqual({ error: LOGIN_ERROR });
    expect(mocks.cookies.has(RESIDENT_SESSION_COOKIE)).toBe(false);
  });

  it("bloquea con el mismo mensaje tras el máximo de fallos", async () => {
    for (let i = 0; i < 3; i++) await residentLoginAction({ ...VALID, cedula: "11111111" });
    expect(await residentLoginAction(VALID)).toEqual({ error: LOGIN_ERROR });
    expect(await sessionRows()).toEqual([]);
  });
});
