import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { signActivity, STAFF_ACTIVITY_COOKIE } from "@/server/auth/staff-activity";

import { proxy } from "./proxy";

const state = vi.hoisted(() => ({ metadata: null as unknown, signOuts: [] as string[] }));
const USER = "90000000-0000-4000-8000-000000000001";

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getClaims: async () => ({
        data: state.metadata ? { claims: { sub: USER, app_metadata: state.metadata } } : null,
        error: null,
      }),
      signOut: async ({ scope }: { scope: string }) => {
        state.signOuts.push(scope);
        return { error: null };
      },
    },
  }),
}));

const P1 = "10000000-0000-4000-8000-000000000001";
const SECRET = "s".repeat(32);
const CONFIG = { secret: SECRET, idleMinutes: 480 };
const STAFF = { role: "contador", project_id: P1, name: "Ana" };
const HOUR = 3_600_000;

/** Visita con la cookie de actividad firmada `idleMs` atrás (o con `cookie` tal cual). */
async function request(path: string, { idleMs = 0, cookie }: { idleMs?: number; cookie?: string } = {}) {
  const value = cookie ?? signActivity(CONFIG, USER, new Date(Date.now() - idleMs));
  const req = new NextRequest(`http://localhost${path}`, {
    headers: { cookie: `${STAFF_ACTIVITY_COOKIE}=${value}` },
  });
  return proxy(req);
}
const visit = async (path: string, options?: Parameters<typeof request>[1]) =>
  (await request(path, options)).headers.get("location");

beforeEach(() => {
  state.metadata = null;
  state.signOuts = [];
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://auth.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "key");
  vi.stubEnv("DOCUMENT_HMAC_SECRET", SECRET);
  vi.stubEnv("STAFF_SESSION_IDLE_MINUTES", "480");
});
afterEach(() => vi.unstubAllEnvs());

const ADMIN_PATHS = ["/admin", "/admin/pagos", "/admin/secciones", "/admin/ingresar/otra"];

describe("proxy", () => {
  it.each(ADMIN_PATHS)("redirige %s sin sesión o con sesión de residente", async (path) => {
    expect(await visit(path)).toBe("http://localhost/admin/ingresar");
    state.metadata = { role: "residente", project_id: P1, lot_id: P1 };
    expect(await visit(path)).toBe("http://localhost/admin/ingresar");
  });

  it("deja pasar a la administración, y a todos al ingreso y al portal", async () => {
    expect(await visit("/admin/ingresar")).toBeNull();
    expect(await visit("/admin/ingresar/olvide")).toBeNull();
    expect(await visit("/portal")).toBeNull();
    state.metadata = STAFF;
    expect(await visit("/admin/pagos")).toBeNull();
  });

  it("cierra el panel si falta la configuración de Supabase", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    expect(await visit("/admin")).toBe("http://localhost/admin/ingresar");
  });
});

describe("caducidad por inactividad", () => {
  beforeEach(() => {
    state.metadata = STAFF;
  });

  it("con actividad reciente deja pasar y renueva la marca", async () => {
    const response = await request("/admin/pagos", { idleMs: 7 * HOUR });
    expect(response.headers.get("location")).toBeNull();
    const renewed = response.cookies.get(STAFF_ACTIVITY_COOKIE);
    expect(Number(renewed?.value.split(".")[0])).toBeGreaterThan(Date.now() - 60_000);
    expect(renewed).toMatchObject({ httpOnly: true, maxAge: 480 * 60 });
    expect(state.signOuts).toEqual([]);
  });

  it("tras 8 horas sin actividad cierra la sesión en Supabase y lleva al ingreso", async () => {
    const response = await request("/admin/pagos", { idleMs: 8 * HOUR + 1000 });
    expect(response.headers.get("location")).toBe("http://localhost/admin/ingresar?motivo=inactividad");
    expect(state.signOuts).toEqual(["local"]);
    expect(response.cookies.get(STAFF_ACTIVITY_COOKIE)?.value).toBe("");
  });

  it("el plazo sale de la configuración", async () => {
    vi.stubEnv("STAFF_SESSION_IDLE_MINUTES", "30");
    expect(await visit("/admin", { idleMs: 31 * 60_000 })).toMatch(/motivo=inactividad/);
    expect(await visit("/admin", { idleMs: 29 * 60_000 })).toBeNull();
  });

  it.each([
    ["sin marca", ""],
    ["con la marca alterada", `${Date.now()}.${"0".repeat(64)}`],
    ["con la marca de otro usuario", signActivity(CONFIG, "otro", new Date())],
  ])("%s también caduca", async (_case, cookie) => {
    expect(await visit("/admin", { cookie })).toMatch(/motivo=inactividad/);
  });

  it("no afecta al portal del residente", async () => {
    state.metadata = { role: "residente", project_id: P1, lot_id: P1 };
    expect(await visit("/portal", { idleMs: 48 * HOUR })).toBeNull();
    expect(state.signOuts).toEqual([]);
  });
});
