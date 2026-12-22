import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { STAFF_ROLES, type StaffRole } from "@/config/roles";
import { sessions, staffMembers } from "@/db/schema";
import { ForbiddenError } from "@/server/session";
import { sharedTestDb, type TestDb } from "@/test/mariadb";
import { seedStaffUser, sessionCookie, testAuth } from "@/test/staff-auth";

import { RESIDENT_SESSION_COOKIE } from "./cookie-options";
import { createResidentSession } from "./resident-sessions";
import { requireProjectSession, requireStaffSession } from "./staff-session";

const shared = sharedTestDb();

/**
 * `cookie`: lo que ve `cookies()` (incluye lo que una server action acaba de poner).
 * `requestCookie`: el encabezado original de la petición, si es distinto.
 */
const state = vi.hoisted(() => ({ db: null as unknown, cookie: "", requestCookie: null as string | null }));

vi.mock("@/db/client", () => ({ getDb: () => state.db }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ cookie: state.requestCookie ?? state.cookie }),
  cookies: async () => ({ toString: () => state.cookie }),
}));
vi.mock("next/cache", () => ({ io: async () => {} }));

const P1 = "10000000-0000-4000-8000-000000000001";
const INACTIVE = "10000000-0000-4000-8000-000000000002";
const PASSWORD = "clave-segura-123";
const USER = "90000000-0000-4000-8000-000000000001";

const LOT = "20000000-0000-4000-8000-000000000001";
const RESIDENT = "30000000-0000-4000-8000-000000000001";

let db: TestDb["db"];
let testDbSql: TestDb["sql"];

beforeAll(() => {
  vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
  vi.stubEnv("APP_URL", "http://localhost:3000");
  vi.stubEnv("STAFF_SESSION_IDLE_MINUTES", "480");
});
afterAll(() => vi.unstubAllEnvs());

beforeEach(async () => {
  const testDb = await shared.fresh();
  db = testDb.db;
  testDbSql = testDb.sql;
  state.db = db;
  state.cookie = "";
  state.requestCookie = null;
  await testDb.sql.exec(`
    insert into projects (id, name, nit, status) values ('${P1}', 'A', '900000001', 'active'), ('${INACTIVE}', 'B', '900000002', 'inactive');
  `);
});

/** Crea el usuario, ingresa con Better Auth y deja la cookie para la siguiente petición. */
async function signedIn(role: StaffRole, extra: { projectId?: string | null; activeProjectId?: string } = {}) {
  const projectId = extra.projectId !== undefined ? extra.projectId : role === "superadmin" ? null : P1;
  await seedStaffUser(db, { id: USER, email: "ana@demo.co", role, projectId, password: PASSWORD });
  if (extra.activeProjectId) {
    await db.update(staffMembers).set({ activeProjectId: extra.activeProjectId }).where(eq(staffMembers.userId, USER));
  }
  const { headers } = await testAuth(db).api.signInEmail({
    body: { email: "ana@demo.co", password: PASSWORD },
    headers: new Headers(),
    returnHeaders: true,
  });
  state.cookie = sessionCookie(headers);
}

describe("requireStaffSession", () => {
  it("una sesión válida del portal del residente no abre el panel", async () => {
    await testDbSql.exec(`
      insert into lots (id, project_id, block_number, lot_number, area_m2, location) values ('${LOT}', '${P1}', '4', '12', 100, 'middle');
      insert into residents (id, project_id, full_name, document_hash, document_last4) values ('${RESIDENT}', '${P1}', 'Laura', '${"a".repeat(64)}', '4050');
      insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P1}', '${LOT}', '${RESIDENT}', 'owner');
    `);
    const { token } = await createResidentSession(db, {
      projectId: P1,
      residentId: RESIDENT,
      lotId: LOT,
      now: new Date(),
      limits: { maxHours: 168, idleMinutes: 480 },
    });
    state.cookie = `${RESIDENT_SESSION_COOKIE}=${token}`;
    await expect(requireStaffSession()).rejects.toThrow("redirect:/admin/ingresar");
  });

  it.each(STAFF_ROLES)("lee el rol y el proyecto de %s en staff_members", async (role) => {
    await signedIn(role, role === "superadmin" ? { activeProjectId: P1 } : {});
    expect(await requireStaffSession()).toEqual({
      authUserId: USER,
      role,
      projectId: P1,
      projectName: "A",
      userName: "Ana",
    });
  });

  it("sin sesión, al ingreso", async () => {
    await expect(requireStaffSession()).rejects.toThrow("redirect:/admin/ingresar");
    state.cookie = "kopro.session_token=inventada.firma";
    await expect(requireStaffSession()).rejects.toThrow("redirect:/admin/ingresar");
  });

  it("en la misma server action, usa la cookie nueva (cambio de contraseña con las demás sesiones cerradas)", async () => {
    await signedIn("admin");
    state.requestCookie = "kopro.session_token=revocada.firma";
    expect(await requireStaffSession()).toMatchObject({ authUserId: USER, role: "admin" });
  });

  it.each([
    ["usuario desactivado", { status: "disabled" as const }],
    ["usuario que vuelve a quedar invitado", { status: "invited" as const }],
    ["proyecto inactivo", { projectId: INACTIVE }],
  ])("con la sesión abierta, si queda %s, redirige al ingreso en la siguiente petición", async (_case, change) => {
    await signedIn("admin");
    await db.update(staffMembers).set(change).where(eq(staffMembers.userId, USER));
    await expect(requireStaffSession()).rejects.toThrow("redirect:/admin/ingresar");
  });

  it("un cambio de rol rige desde la siguiente petición", async () => {
    await signedIn("admin");
    await db.update(staffMembers).set({ role: "consejo" }).where(eq(staffMembers.userId, USER));
    expect(await requireStaffSession()).toMatchObject({ role: "consejo" });
  });

  it("el superadmin sin proyecto activo va a elegir un proyecto", async () => {
    await signedIn("superadmin");
    expect(await requireStaffSession()).toMatchObject({ projectId: null, projectName: "Sin proyecto activo" });
    await expect(requireProjectSession()).rejects.toThrow("redirect:/admin/proyectos");
  });

  it("el superadmin puede trabajar en un proyecto inactivo", async () => {
    await signedIn("superadmin", { activeProjectId: INACTIVE });
    expect(await requireProjectSession()).toMatchObject({ projectId: INACTIVE });
  });

  it("rechaza a un rol que no está permitido en la acción", async () => {
    await signedIn("consejo");
    await expect(requireStaffSession(["admin"])).rejects.toThrow(ForbiddenError);
  });
});

describe("caducidad por inactividad", () => {
  const lastActivity = (msAgo: number) =>
    db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - msAgo + 480 * 60_000) })
      .where(eq(sessions.userId, USER));

  it("tras el plazo sin actividad, la sesión ya no vale y vuelve al ingreso", async () => {
    await signedIn("admin");
    await lastActivity(8 * 3_600_000 + 1000);
    await expect(requireStaffSession()).rejects.toThrow("redirect:/admin/ingresar");
  });

  it("dentro del plazo sigue valiendo", async () => {
    await signedIn("admin");
    await lastActivity(7 * 3_600_000);
    await expect(requireStaffSession()).resolves.toMatchObject({ role: "admin" });
  });
});
