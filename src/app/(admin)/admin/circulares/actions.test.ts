import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StaffSession } from "@/server/auth/staff-session";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { ADMIN, P1, seedPaymentsFixture } from "@/test/payments-fixture";

import { createCircularAction, deleteCircularAction, publishCircularAction, withdrawCircularAction } from "./actions";

const mocks = vi.hoisted(() => ({ db: null as unknown, session: vi.fn() }));

vi.mock("@/db/client", () => ({ getDb: () => mocks.db }));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("@/server/auth/staff-session", () => ({ requireStaffSession: mocks.session }));

const shared = sharedTestDb();
let sql: TestSql;

const staff = (role: StaffSession["role"] = "admin"): StaffSession => ({ authUserId: ADMIN, userName: "Ana", role, projectId: P1, projectName: "Proyecto A" });

const form = (fields: Record<string, string | string[]>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) for (const v of [value].flat()) data.append(key, v);
  return data;
};
const DRAFT = { title: "Aviso", body: "Texto del aviso", audience: "blocks", blocks: ["4"], important: "on" };

/** Las tres condiciones de la vista previa local: la sección (con código) se abre. */
function localPreview() {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("DATABASE_URL", "mysql://kopro:clave@127.0.0.1:3306/kopro_dev");
}

beforeEach(async () => {
  vi.resetAllMocks();
  const fresh = await shared.fresh();
  sql = fresh.sql;
  mocks.db = fresh.db;
  mocks.session.mockImplementation(async (allowed: readonly string[]) => {
    const session = staff();
    if (!allowed.includes(session.role)) throw new Error("no permitido");
    return session;
  });
  await seedPaymentsFixture(sql);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("acciones de circulares en el panel", () => {
  it("con la sección bloqueada no hacen nada", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const result = await createCircularAction(P1, form(DRAFT));
    expect(result).toEqual({ ok: false, error: expect.stringContaining("Próximamente") });
    expect(await publishCircularAction(P1, crypto.randomUUID())).toMatchObject({ ok: false, error: expect.stringContaining("Próximamente") });
    expect((await sql.query(`select id from circulars`)).rows).toEqual([]);
  });

  it("abierta (vista previa local): crear, publicar y retirar; el motivo es obligatorio", async () => {
    localPreview();
    const created = await createCircularAction(P1, form(DRAFT));
    if (!created.ok) throw new Error(created.error);
    expect((await sql.query(`select audience, important from circulars`)).rows).toEqual([{ audience: "blocks", important: 1 }]);
    expect(await publishCircularAction(P1, created.data.id)).toEqual({ ok: true, data: { number: 1 } });
    expect(await withdrawCircularAction(P1, created.data.id, form({ reason: "  " }))).toMatchObject({ ok: false, fields: { reason: expect.any(String) } });
    expect(await withdrawCircularAction(P1, created.data.id, form({ reason: "Error" }))).toEqual({ ok: true, data: null });
    expect(await deleteCircularAction(P1, created.data.id)).toMatchObject({ ok: false, error: expect.stringContaining("ya se publicó") });
  });

  it("valida la entrada: sin manzanas, manzana inexistente, proyecto de la pantalla distinto", async () => {
    localPreview();
    expect(await createCircularAction(P1, form({ ...DRAFT, blocks: [] }))).toMatchObject({ ok: false, fields: { blocks: "Elige al menos una manzana." } });
    expect(await createCircularAction(P1, form({ ...DRAFT, blocks: ["9"] }))).toMatchObject({ ok: false, error: "La manzana 9 no existe en el proyecto." });
    expect(await createCircularAction(crypto.randomUUID(), form(DRAFT))).toMatchObject({ ok: false, error: expect.stringContaining("proyecto activo cambió") });
    expect(await publishCircularAction(P1, "no-es-un-uuid")).toMatchObject({ ok: false });
    expect((await sql.query(`select id from circulars`)).rows).toEqual([]);
  });

  it("consejo y contador no gestionan", async () => {
    localPreview();
    for (const role of ["consejo", "contador"] as const) {
      mocks.session.mockImplementation(async (allowed: readonly string[]) => {
        if (!allowed.includes(role)) {
          const { ForbiddenError } = await import("@/server/session");
          throw new ForbiddenError();
        }
        return staff(role);
      });
      expect(await createCircularAction(P1, form(DRAFT))).toMatchObject({ ok: false });
    }
    expect((await sql.query(`select id from circulars`)).rows).toEqual([]);
  });
});
