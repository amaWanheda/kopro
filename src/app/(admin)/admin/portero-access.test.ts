import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LoginRole } from "@/config/roles";
import type { ProjectSession } from "@/server/auth/staff-session";
import { ForbiddenError } from "@/server/session";

/*
 * El portero solo entra a Portería, a «Mi cuenta», al cambio de proyecto y al
 * cierre de sesión. Esta prueba recorre TODAS las páginas, rutas y acciones del
 * panel (`import.meta.glob`: una página nueva queda cubierta sola) con una sesión
 * de portero, todas las secciones abiertas y una base que falla al tocarla: fuera
 * de lo permitido, cada una debe rechazarlo sin leer datos.
 */

const P1 = "10000000-0000-4000-8000-000000000001";
const ID = "70000000-0000-4000-8000-000000000001";

const mocks = vi.hoisted(() => ({
  session: null as unknown as ProjectSession,
  dbTouched: [] as string[],
  alerts: vi.fn(),
}));

/** Base que registra y rechaza cualquier uso: si una página la toca, admitió al portero. */
const trapDb: unknown = new Proxy(
  {},
  {
    get(_target, prop) {
      mocks.dbTouched.push(String(prop));
      throw new Error(`DB_REACHED:${String(prop)}`);
    },
  },
);

vi.mock("@/db/client", () => ({ getDb: () => trapDb }));
vi.mock("next/cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/cache")>()),
  refresh: vi.fn(),
  revalidatePath: vi.fn(),
  io: vi.fn(async () => undefined),
}));
vi.mock("@/server/sections", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/sections")>();
  // Todas abiertas: el bloqueo de la sección no debe tapar la falta de permiso.
  return { ...actual, isSectionOpen: () => true, assertSectionAvailable: () => undefined, requireSection: () => undefined, localPreviewSlugs: () => [] };
});
vi.mock("@/server/payments/alerts", () => ({ countOpenPaymentAlerts: mocks.alerts }));
vi.mock("@/server/ibc-notices", () => ({ countOpenIbcAlerts: mocks.alerts }));
vi.mock("@/server/auth/staff-session", async () => {
  const { STAFF_ROLES } = await import("@/config/roles");
  const check = (allowed: readonly LoginRole[] = STAFF_ROLES) => {
    if (!allowed.includes(mocks.session.role)) throw new ForbiddenError();
    return mocks.session;
  };
  return {
    NO_ACTIVE_PROJECT: "Sin proyecto activo",
    getStaffSession: async () => mocks.session,
    loadStaffSession: async () => mocks.session,
    requireStaffSession: async (allowed?: readonly LoginRole[]) => check(allowed),
    requireProjectSession: async (allowed?: readonly LoginRole[]) => check(allowed),
    chooseProjectPath: () => "/admin",
  };
});

const portero = (): ProjectSession => ({ authUserId: ID, userName: "Vigilante", role: "portero", projectId: P1, projectName: "Proyecto A" });

/** Parámetros de ruta: un uuid para cualquier segmento; `slug`, una sección real. */
const params = (slug = "pqr") => Promise.resolve(new Proxy({}, { get: (_t, prop) => (prop === "slug" ? slug : prop === "then" ? undefined : ID) }));

type Outcome = { kind: "forbidden" } | { kind: "not_found" } | { kind: "redirect"; to: string } | { kind: "other"; detail: string };

function classify(value: unknown, thrown: boolean): Outcome {
  if (thrown) {
    if (value instanceof ForbiddenError) return { kind: "forbidden" };
    const digest = value instanceof Error && "digest" in value ? String(value.digest) : "";
    if (digest.startsWith("NEXT_REDIRECT")) return { kind: "redirect", to: digest.split(";")[2] ?? "" };
    if (digest.startsWith("NEXT_HTTP_ERROR_FALLBACK;404")) return { kind: "not_found" };
    return { kind: "other", detail: value instanceof Error ? value.message : String(value) };
  }
  if (value instanceof Response) return value.status === 403 ? { kind: "forbidden" } : value.status === 404 ? { kind: "not_found" } : { kind: "other", detail: `HTTP ${value.status}` };
  if (value && typeof value === "object" && "ok" in value && value.ok === false && "error" in value) {
    return value.error === new ForbiddenError().message ? { kind: "forbidden" } : { kind: "other", detail: String(value.error) };
  }
  return { kind: "other", detail: "admitido" };
}

async function run(fn: () => unknown): Promise<Outcome> {
  try {
    return classify(await fn(), false);
  } catch (error) {
    return classify(error, true);
  }
}

type Entry = { file: string; kind: "page" | "route" | "actions"; name: string; call: () => unknown };

const loaders = import.meta.glob(["./**/page.tsx", "./**/route.ts", "./**/actions.ts"]);

/** Cada página, cada método de cada ruta y cada acción exportada. */
async function entries(): Promise<Entry[]> {
  const list: Entry[] = [];
  for (const [file, load] of Object.entries(loaders)) {
    const mod = (await load()) as Record<string, unknown>;
    const kind = file.endsWith("page.tsx") ? "page" : file.endsWith("route.ts") ? "route" : "actions";
    for (const [name, value] of Object.entries(mod)) {
      if (typeof value !== "function") continue;
      if (kind === "page" && name !== "default") continue;
      if (kind === "route" && !["GET", "POST", "PUT", "PATCH", "DELETE"].includes(name)) continue;
      const fn = value as (...args: unknown[]) => unknown;
      const call =
        kind === "page"
          ? () => fn({ params: params(), searchParams: Promise.resolve({}) })
          : kind === "route"
            ? () => fn(new Request(`http://localhost/admin/x?id=${ID}`), { params: params() })
            : // El proyecto primero; luego formularios vacíos (nada debería leerse antes del permiso).
              () => fn(P1, ...Array.from({ length: Math.max(0, fn.length - 1) }, () => new FormData()));
      list.push({ file, kind, name, call });
    }
  }
  return list;
}

/** Lo único que el portero puede abrir del panel. */
const PORTERO_FILES = (file: string) =>
  file.startsWith("./porteria/") || file.startsWith("./cuenta/") || file === "./actions.ts" || file === "./page.tsx" || file === "./secciones/[slug]/page.tsx";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session = portero();
  mocks.dbTouched = [];
});

describe("el portero en el panel", () => {
  it("toda página, ruta y acción fuera de Portería, Mi cuenta y el cambio de proyecto lo rechaza sin leer datos", async () => {
    const all = await entries();
    // La prueba no es vacía: recorre el panel completo.
    expect(all.filter((e) => e.kind === "page").length).toBeGreaterThan(30);
    expect(all.filter((e) => e.kind === "route").length).toBeGreaterThan(5);
    expect(all.filter((e) => e.kind === "actions").length).toBeGreaterThan(40);

    const admitted: string[] = [];
    for (const entry of all.filter((e) => !PORTERO_FILES(e.file))) {
      mocks.dbTouched = [];
      const outcome = await run(entry.call);
      const rejected = outcome.kind === "forbidden" || outcome.kind === "not_found";
      if (!rejected || mocks.dbTouched.length > 0) admitted.push(`${entry.file} ${entry.name}: ${JSON.stringify(outcome)} db=${mocks.dbTouched.join(",")}`);
    }
    expect(admitted).toEqual([]);
  });

  it("«Próximamente» solo de Portería; las demás secciones lo rechazan", async () => {
    const { default: SectionPage } = await import("./secciones/[slug]/page");
    expect(await run(() => SectionPage({ params: params("porteria") } as never))).toEqual({ kind: "redirect", to: "/admin/porteria" });
    expect(await run(() => SectionPage({ params: params("pagos") } as never))).toEqual({ kind: "forbidden" });
    expect(await run(() => SectionPage({ params: params("mantenimiento") } as never))).toEqual({ kind: "forbidden" });
  });

  it("su inicio es Portería, sin leer datos de otras secciones", async () => {
    const { default: Home } = await import("./page");
    expect(await run(() => Home())).toEqual({ kind: "redirect", to: "/admin/porteria" });
    expect(mocks.dbTouched).toEqual([]);
  });

  it("entra a Portería, a su historial y a Mi cuenta", async () => {
    for (const file of ["./porteria/page.tsx", "./porteria/historial/page.tsx", "./cuenta/page.tsx"]) {
      const { default: Page } = (await loaders[file]!()) as { default: (props: unknown) => unknown };
      mocks.dbTouched = [];
      await run(() => Page({ params: params(), searchParams: Promise.resolve({}) }));
      // Pasó el permiso: fue a leer sus datos (la base de la prueba lo corta ahí).
      expect(mocks.dbTouched.length, file).toBeGreaterThan(0);
    }
  });

  it("los demás roles conservan sus permisos: el contador no entra a Portería; admin y consejo sí", async () => {
    const { default: GatePage } = await import("./porteria/page");
    mocks.session = { ...portero(), role: "contador" };
    expect(await run(() => GatePage({ searchParams: Promise.resolve({}) } as never))).toEqual({ kind: "forbidden" });
    for (const role of ["superadmin", "admin", "consejo"] as const) {
      mocks.session = { ...portero(), role };
      mocks.dbTouched = [];
      await run(() => GatePage({ searchParams: Promise.resolve({}) } as never));
      expect(mocks.dbTouched.length, role).toBeGreaterThan(0);
    }
    // Y siguen entrando a lo suyo: el admin a Lotes, el contador a Pagos.
    const { default: LotsPage } = await import("./lotes/page");
    mocks.session = { ...portero(), role: "admin" };
    mocks.dbTouched = [];
    expect((await run(() => LotsPage({ searchParams: Promise.resolve({}) } as never))).kind).not.toBe("forbidden");
  });

  it("el layout no consulta alertas ni contadores para el portero", async () => {
    vi.doMock("@/server/projects", async (importOriginal) => ({
      ...(await importOriginal<typeof import("@/server/projects")>()),
      listSwitchableProjects: async () => [{ id: P1, name: "Proyecto A", active: true }],
    }));
    vi.resetModules();
    const { default: Layout } = await import("./layout");
    await Layout({ children: null } as never);
    expect(mocks.alerts).not.toHaveBeenCalled();
    expect(mocks.dbTouched).toEqual([]);
    vi.doUnmock("@/server/projects");
  });
});
