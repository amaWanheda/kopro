import { beforeEach, describe, expect, it, vi } from "vitest";

import { LAST_PROJECT_COOKIE, LOGIN_ERROR } from "@/config/auth";
import { hashDocument } from "@/server/auth/crypto";
import type { LoginDeps } from "@/server/auth/login-attempts";
import { createTestDb } from "@/test/pglite";

import { residentLoginAction } from "./actions";

const mocks = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
  getLoginDeps: vi.fn(),
  logLoginFailure: vi.fn(),
  prepareResidentAuthUser: vi.fn(),
  establishSession: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    set: (name: string, value: string) => void mocks.cookies.set(name, value),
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
vi.mock("@/server/auth/supabase", () => ({
  createSupabaseServerClient: vi.fn(),
  establishSession: mocks.establishSession,
  prepareResidentAuthUser: mocks.prepareResidentAuthUser,
}));

const SECRET = "s".repeat(32);
const A = "10000000-0000-4000-8000-000000000001";
const B = "10000000-0000-4000-8000-000000000002";
const INACTIVE = "10000000-0000-4000-8000-000000000003";
const MISSING = "10000000-0000-4000-8000-000000000099";
const LOT = "20000000-0000-4000-8000-000000000001";
const RESIDENT = "30000000-0000-4000-8000-000000000001";
const AUTH_USER = "90000000-0000-4000-8000-000000000001";
const VALID = { projectId: A, blockNumber: "4", lotNumber: "12", cedula: "79000111" };

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.cookies.clear();
  const { pg, db } = await createTestDb();
  const deps: LoginDeps = {
    db,
    secret: SECRET,
    limits: { windowMinutes: 15, maxPerIp: 20, maxPerTarget: 3 },
    now: () => new Date(),
  };
  mocks.getLoginDeps.mockReturnValue(deps);
  mocks.prepareResidentAuthUser.mockResolvedValue({ userId: AUTH_USER, tokenHash: "token" });
  await pg.exec(`
    insert into auth.users (id) values ('${AUTH_USER}');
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
    await expect(residentLoginAction(VALID)).rejects.toThrow("redirect:/portal");
    expect(mocks.prepareResidentAuthUser).toHaveBeenCalledWith({
      projectId: A,
      lotId: LOT,
      residentId: RESIDENT,
    });
    expect(mocks.establishSession).toHaveBeenCalledWith("token");
    expect(mocks.cookies.get(LAST_PROJECT_COOKIE)).toBe(A);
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
    mocks.prepareResidentAuthUser.mockRejectedValueOnce(new Error("caída"));
    expect(await residentLoginAction(VALID)).toEqual({ error: LOGIN_ERROR });
    expect(mocks.establishSession).not.toHaveBeenCalled();
  });

  it("bloquea con el mismo mensaje tras el máximo de fallos", async () => {
    for (let i = 0; i < 3; i++) await residentLoginAction({ ...VALID, cedula: "11111111" });
    expect(await residentLoginAction(VALID)).toEqual({ error: LOGIN_ERROR });
    expect(mocks.establishSession).not.toHaveBeenCalled();
  });
});
