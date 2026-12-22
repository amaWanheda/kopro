import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { sessions } from "@/db/schema";
import { RESIDENT_SESSION_COOKIE } from "@/server/auth/cookie-options";
import { sharedTestDb, type TestDb } from "@/test/mariadb";
import { seedStaffUser, sessionCookie, testAuth } from "@/test/staff-auth";

const state = vi.hoisted(() => ({ db: null as unknown }));

vi.mock("@/db/client", () => ({ getDb: () => state.db }));

const shared = sharedTestDb();
const P1 = "10000000-0000-4000-8000-000000000001";
const USER = "90000000-0000-4000-8000-000000000001";
const PASSWORD = "clave-segura-123";
const IDLE_MINUTES = 480;

let db: TestDb["db"];

beforeAll(() => {
  vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
  vi.stubEnv("APP_URL", "http://localhost");
  vi.stubEnv("STAFF_SESSION_IDLE_MINUTES", String(IDLE_MINUTES));
});
afterAll(() => vi.unstubAllEnvs());

beforeEach(async () => {
  const testDb = await shared.fresh();
  db = testDb.db;
  state.db = db;
  await testDb.sql.exec(`insert into projects (id, name, nit) values ('${P1}', 'Uno', '900000001')`);
  await seedStaffUser(db, { id: USER, email: "ana@demo.co", role: "contador", projectId: P1, password: PASSWORD });
});

async function signIn(): Promise<string> {
  const { headers } = await testAuth(db, IDLE_MINUTES).api.signInEmail({
    body: { email: "ana@demo.co", password: PASSWORD },
    headers: new Headers(),
    returnHeaders: true,
  });
  return sessionCookie(headers);
}

async function request(path: string, cookie = "") {
  const { proxy } = await import("./proxy");
  return proxy(new NextRequest(`http://localhost${path}`, { headers: cookie ? { cookie } : {} }));
}
const visit = async (path: string, cookie?: string) => (await request(path, cookie)).headers.get("location");

const ADMIN_PATHS = ["/admin", "/admin/pagos", "/admin/secciones", "/admin/ingresar/otra"];

describe("proxy", () => {
  it.each(ADMIN_PATHS)("redirige %s sin sesión al ingreso", async (path) => {
    expect(await visit(path)).toBe("http://localhost/admin/ingresar");
  });

  it("deja pasar a la administración con sesión, y a todos a los ingresos", async () => {
    expect(await visit("/admin/ingresar")).toBeNull();
    expect(await visit("/admin/ingresar/olvide")).toBeNull();
    expect(await visit("/")).toBeNull();
    expect(await visit("/admin/pagos", await signIn())).toBeNull();
  });

  it("una cookie inventada no sirve", async () => {
    expect(await visit("/admin", "kopro.session_token=inventada.firma")).toMatch(/\/admin\/ingresar/);
  });

  it.each(["/portal", "/portal/pagos"])("redirige %s sin cookie de residente al ingreso", async (path) => {
    expect(await visit(path)).toBe("http://localhost/");
    // La cookie de residente pasa; su vigencia la comprueba `requireResidentSession` contra la base.
    expect(await visit(path, `${RESIDENT_SESSION_COOKIE}=${"t".repeat(43)}`)).toBeNull();
  });

  it("la sesión de la administración no abre el portal", async () => {
    expect(await visit("/portal", await signIn())).toBe("http://localhost/");
  });

  it("una cookie de residente no abre el panel", async () => {
    const cookie = `${RESIDENT_SESSION_COOKIE}=${"t".repeat(43)}`;
    for (const path of ADMIN_PATHS) expect(await visit(path, cookie)).toMatch(/^http:\/\/localhost\/admin\/ingresar/);
  });
});

describe("caducidad por inactividad", () => {
  /** Deja la última renovación de la sesión `msAgo` atrás. */
  const lastActivity = (msAgo: number) =>
    db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - msAgo + IDLE_MINUTES * 60_000) })
      .where(eq(sessions.userId, USER));

  it("con actividad reciente deja pasar y renueva el vencimiento y la cookie", async () => {
    const cookie = await signIn();
    await lastActivity(7 * 3_600_000);
    const response = await request("/admin/pagos", cookie);
    expect(response.headers.get("location")).toBeNull();
    const renewed = response.headers.getSetCookie().find((c) => c.startsWith("kopro.session_token="));
    expect(renewed).toMatch(/HttpOnly/i);
    expect(renewed).toMatch(new RegExp(`Max-Age=${IDLE_MINUTES * 60}`));
    const [row] = await db.select({ expiresAt: sessions.expiresAt }).from(sessions);
    expect((row?.expiresAt.getTime() ?? 0) - Date.now()).toBeGreaterThan((IDLE_MINUTES - 1) * 60_000);
  });

  it("tras el plazo sin actividad cierra la sesión y lleva al ingreso explicando el motivo", async () => {
    const cookie = await signIn();
    await lastActivity(IDLE_MINUTES * 60_000 + 1000);
    const response = await request("/admin/pagos", cookie);
    expect(response.headers.get("location")).toBe("http://localhost/admin/ingresar?motivo=inactividad");
    expect(response.cookies.get("kopro.session_token")?.value).toBe("");
    // Better Auth borra la sesión vencida.
    expect(await db.select().from(sessions)).toEqual([]);
  });

  it("una sesión cerrada (p. ej. al desactivar al usuario) tampoco pasa", async () => {
    const cookie = await signIn();
    await db.delete(sessions);
    expect(await visit("/admin", cookie)).toMatch(/motivo=inactividad/);
  });
});

describe("sin configuración", () => {
  it("cierra el panel si falta BETTER_AUTH_SECRET", async () => {
    vi.resetModules();
    vi.stubEnv("BETTER_AUTH_SECRET", "");
    try {
      const { proxy } = await import("./proxy");
      const response = await proxy(new NextRequest("http://localhost/admin"));
      expect(response.headers.get("location")).toBe("http://localhost/admin/ingresar");
    } finally {
      vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
      vi.resetModules();
    }
  });
});
