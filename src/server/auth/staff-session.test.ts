import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { LOGIN_ROLES, type LoginRole, STAFF_ROLES } from "@/config/roles";
import { projects, sessions, staffMembers, staffProjectAccess } from "@/db/schema";
import { setActiveProject } from "@/server/projects";
import { ForbiddenError } from "@/server/session";
import { sharedTestDb, type TestDb } from "@/test/mariadb";
import { seedStaffUser, sessionCookie, testAuth } from "@/test/staff-auth";

import { RESIDENT_SESSION_COOKIE } from "./cookie-options";
import { createResidentSession } from "./resident-sessions";
import { loadStaffSession, requireProjectSession, requireStaffSession } from "./staff-session";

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
const P3 = "10000000-0000-4000-8000-000000000003";
const FOREIGN = "10000000-0000-4000-8000-000000000004";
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
    insert into projects (id, name, nit, status) values
      ('${P1}', 'A', '900000001', 'active'), ('${INACTIVE}', 'B', '900000002', 'inactive'),
      ('${P3}', 'C', '900000003', 'active'), ('${FOREIGN}', 'D', '900000004', 'active');
  `);
});

/** Crea el usuario, ingresa con Better Auth y deja la cookie para la siguiente petición. */
async function signedIn(role: LoginRole, extra: { projectIds?: string[]; activeProjectId?: string } = {}) {
  const projectIds = extra.projectIds ?? (role === "superadmin" ? [] : [P1]);
  await seedStaffUser(db, { id: USER, email: "ana@demo.co", role, projectIds, password: PASSWORD });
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

  it("el portero ingresa igual, pero solo donde se le nombra (LOGIN_ROLES o Portería)", async () => {
    await signedIn("portero");
    expect(await requireStaffSession(LOGIN_ROLES)).toEqual({ authUserId: USER, role: "portero", projectId: P1, projectName: "A", userName: "Ana" });
    // El valor por defecto (STAFF_ROLES) lo deja fuera.
    await expect(requireStaffSession()).rejects.toThrow(ForbiddenError);
    await expect(requireProjectSession()).rejects.toThrow(ForbiddenError);
  });

  it("el portero cambia de proyecto entre los suyos y no entra a otros", async () => {
    await signedIn("portero", { projectIds: [P1, P3], activeProjectId: P1 });
    const current = () => requireProjectSession(LOGIN_ROLES);
    await setActiveProject({ db, session: await current() }, P3);
    expect(await current()).toMatchObject({ role: "portero", projectId: P3 });
    await expect(setActiveProject({ db, session: await current() }, FOREIGN)).rejects.toThrow(ForbiddenError);
    await expect(setActiveProject({ db, session: await current() }, INACTIVE)).rejects.toThrow(ForbiddenError);
    expect(await current()).toMatchObject({ projectId: P3 });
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
  ])("con la sesión abierta, si queda %s, redirige al ingreso en la siguiente petición", async (_case, change) => {
    await signedIn("admin");
    await db.update(staffMembers).set(change).where(eq(staffMembers.userId, USER));
    await expect(requireStaffSession()).rejects.toThrow("redirect:/admin/ingresar");
  });

  it("con la sesión abierta, si su único proyecto queda inactivo, redirige al ingreso", async () => {
    await signedIn("admin");
    await db.update(projects).set({ status: "inactive" }).where(eq(projects.id, P1));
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

describe("varios proyectos", () => {
  const removeAccess = (projectId: string) =>
    db
      .delete(staffProjectAccess)
      .where(and(eq(staffProjectAccess.userId, USER), eq(staffProjectAccess.projectId, projectId)));
  const session = async () => (await loadStaffSession(db, USER))!;

  it.each(["admin", "consejo", "contador"] as const)(
    "%s con varios proyectos y sin elegir: va a elegir entre los suyos",
    async (role) => {
      await signedIn(role, { projectIds: [P1, P3] });
      expect(await requireStaffSession()).toMatchObject({ role, projectId: null, projectName: "Sin proyecto activo" });
      await expect(requireProjectSession()).rejects.toThrow("redirect:/admin");
    },
  );

  it("entra al último que eligió si sigue teniendo acceso y está activo", async () => {
    await signedIn("contador", { projectIds: [P1, P3], activeProjectId: P3 });
    expect(await requireProjectSession()).toMatchObject({ projectId: P3, projectName: "C" });
  });

  it("con un solo proyecto activo entra directo, aunque tenga otros inactivos", async () => {
    await signedIn("contador", { projectIds: [P1, INACTIVE] });
    expect(await requireProjectSession()).toMatchObject({ projectId: P1 });
  });

  it("si el último elegido queda inactivo, vuelve a elegir entre los demás", async () => {
    await signedIn("contador", { projectIds: [P1, P3, INACTIVE], activeProjectId: P3 });
    await db.update(projects).set({ status: "inactive" }).where(eq(projects.id, P3));
    // Queda uno solo activo: entra directo a ese.
    expect(await requireProjectSession()).toMatchObject({ projectId: P1 });
  });

  it("cambia de proyecto: el servidor guarda la elección y la siguiente petición la usa", async () => {
    await signedIn("contador", { projectIds: [P1, P3], activeProjectId: P1 });
    await setActiveProject({ db, session: await session() }, P3);
    expect(await requireProjectSession()).toMatchObject({ projectId: P3, projectName: "C" });
    await setActiveProject({ db, session: await session() }, P1);
    expect(await requireProjectSession()).toMatchObject({ projectId: P1, projectName: "A" });
  });

  it.each([
    ["ajeno", FOREIGN],
    ["inactivo, aunque sea suyo", INACTIVE],
    ["que no existe", "10000000-0000-4000-8000-000000000099"],
  ])("rechaza elegir un proyecto %s y no cambia el activo", async (_case, projectId) => {
    await signedIn("admin", { projectIds: [P1, P3, INACTIVE], activeProjectId: P1 });
    await expect(setActiveProject({ db, session: await session() }, projectId)).rejects.toThrow(ForbiddenError);
    expect(await requireProjectSession()).toMatchObject({ projectId: P1 });
  });

  it("un proyecto activo ajeno escrito a mano en la base no da acceso", async () => {
    await signedIn("admin", { projectIds: [P1, P3] });
    await db.update(staffMembers).set({ activeProjectId: FOREIGN }).where(eq(staffMembers.userId, USER));
    expect(await requireStaffSession()).toMatchObject({ projectId: null });
    await expect(requireProjectSession()).rejects.toThrow("redirect:/admin");
  });

  it("con la sesión abierta, quitarle el proyecto activo rige en la siguiente petición", async () => {
    await signedIn("contador", { projectIds: [P1, P3, FOREIGN], activeProjectId: P3 });
    expect(await requireProjectSession()).toMatchObject({ projectId: P3 });
    await removeAccess(P3);
    await expect(requireProjectSession()).rejects.toThrow("redirect:/admin");
    await removeAccess(FOREIGN);
    // Le queda uno: entra directo a ese.
    expect(await requireProjectSession()).toMatchObject({ projectId: P1 });
    await removeAccess(P1);
    // Sin proyectos, fuera del panel.
    await expect(requireStaffSession()).rejects.toThrow("redirect:/admin/ingresar");
  });

  it("sin ningún proyecto activo no puede abrir sesión", async () => {
    await seedStaffUser(db, { id: USER, email: "ana@demo.co", role: "contador", projectIds: [INACTIVE], password: PASSWORD });
    await expect(
      testAuth(db).api.signInEmail({ body: { email: "ana@demo.co", password: PASSWORD }, headers: new Headers() }),
    ).rejects.toBeTruthy();
  });

  it("el superadmin no tiene filas de acceso y elige cualquier proyecto, también inactivo", async () => {
    await signedIn("superadmin");
    await setActiveProject({ db, session: await session() }, INACTIVE);
    expect(await requireProjectSession()).toMatchObject({ projectId: INACTIVE });
    await setActiveProject({ db, session: await session() }, FOREIGN);
    expect(await requireProjectSession()).toMatchObject({ projectId: FOREIGN });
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
