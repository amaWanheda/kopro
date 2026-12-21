import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STAFF_ROLES } from "@/config/roles";
import { ForbiddenError } from "@/server/session";
import { createTestDb } from "@/test/pglite";

import { signActivity } from "./staff-activity";
import { requireProjectSession, requireStaffSession } from "./staff-session";

const state = vi.hoisted(() => ({
  db: null as unknown,
  metadata: null as unknown,
  activity: undefined as string | undefined,
}));

vi.mock("@/db/client", () => ({ getDb: () => state.db }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "staff_activity" && state.activity ? { name, value: state.activity } : undefined,
  }),
}));
vi.mock("./supabase", () => ({
  createSupabaseServerClient: async () => ({
    auth: {
      getUser: async () =>
        state.metadata
          ? { data: { user: { id: "u1", app_metadata: state.metadata } }, error: null }
          : { data: { user: null }, error: new Error("sin sesión") },
    },
  }),
}));

const P1 = "10000000-0000-4000-8000-000000000001";
const SECRET = "s".repeat(32);
const INACTIVE = "10000000-0000-4000-8000-000000000002";

beforeEach(async () => {
  const { pg, db } = await createTestDb();
  state.db = db;
  state.metadata = null;
  vi.stubEnv("DOCUMENT_HMAC_SECRET", SECRET);
  vi.stubEnv("STAFF_SESSION_IDLE_MINUTES", "480");
  state.activity = signActivity({ secret: SECRET, idleMinutes: 480 }, "u1", new Date());
  await pg.exec(`
    insert into projects (id, name, nit, status) values ('${P1}', 'A', '900000001', 'active'), ('${INACTIVE}', 'B', '900000002', 'inactive');
  `);
});

afterEach(() => vi.unstubAllEnvs());

describe("requireStaffSession", () => {
  it.each(STAFF_ROLES)("guarda el rol y el proyecto de %s", async (role) => {
    state.metadata =
      role === "superadmin"
        ? { role, project_id: null, active_project_id: P1, name: "Ana" }
        : { role, project_id: P1, name: "Ana" };
    expect(await requireStaffSession()).toMatchObject({
      role,
      projectId: P1,
      projectName: "A",
      userName: "Ana",
    });
  });

  it.each([
    ["sin sesión", null],
    ["residente", { role: "residente", project_id: P1, name: "Ana" }],
    ["admin sin proyecto", { role: "admin", name: "Ana" }],
    ["usuario desactivado", { role: "admin", project_id: P1, name: "Ana", disabled: true }],
    ["superadmin desactivado", { role: "superadmin", name: "Ana", disabled: true }],
    ["proyecto inactivo", { role: "admin", project_id: INACTIVE, name: "Ana" }],
  ])("redirige al ingreso: %s", async (_case, metadata) => {
    state.metadata = metadata;
    await expect(requireStaffSession()).rejects.toThrow("redirect:/admin/ingresar");
  });

  it("el superadmin sin proyecto activo va a elegir un proyecto", async () => {
    state.metadata = { role: "superadmin", name: "Ana" };
    expect(await requireStaffSession()).toMatchObject({ projectId: null });
    await expect(requireProjectSession()).rejects.toThrow("redirect:/admin/proyectos");
  });

  it("el superadmin puede trabajar en un proyecto inactivo; un admin no elige proyecto", async () => {
    state.metadata = { role: "superadmin", active_project_id: INACTIVE, name: "Ana" };
    expect(await requireProjectSession()).toMatchObject({ projectId: INACTIVE });
    state.metadata = { role: "admin", project_id: P1, active_project_id: INACTIVE, name: "Ana" };
    expect(await requireProjectSession()).toMatchObject({ projectId: P1 });
  });

  it("rechaza a un rol que no está permitido en la acción", async () => {
    state.metadata = { role: "consejo", project_id: P1, name: "Ana" };
    await expect(requireStaffSession(["admin"])).rejects.toThrow(ForbiddenError);
  });
});

describe("caducidad por inactividad", () => {
  beforeEach(() => {
    state.metadata = { role: "admin", project_id: P1, name: "Ana" };
  });

  it("tras el plazo sin actividad, la sesión ya no vale y vuelve al ingreso", async () => {
    const nineHoursAgo = new Date(Date.now() - 9 * 3_600_000);
    state.activity = signActivity({ secret: SECRET, idleMinutes: 480 }, "u1", nineHoursAgo);
    await expect(requireStaffSession()).rejects.toThrow("redirect:/admin/ingresar");
  });

  it("sin marca de actividad tampoco vale", async () => {
    state.activity = undefined;
    await expect(requireStaffSession()).rejects.toThrow("redirect:/admin/ingresar");
  });

  it("dentro del plazo sigue valiendo", async () => {
    const sevenHoursAgo = new Date(Date.now() - 7 * 3_600_000);
    state.activity = signActivity({ secret: SECRET, idleMinutes: 480 }, "u1", sevenHoursAgo);
    await expect(requireStaffSession()).resolves.toMatchObject({ role: "admin" });
  });
});
