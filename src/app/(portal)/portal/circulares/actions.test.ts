import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { circularDraftSchema } from "@/lib/validation/circulars";
import { createCircularDraft, publishCircular } from "@/server/circulars";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { ADMIN, NOW, P1, residentSession, seedPaymentsFixture } from "@/test/payments-fixture";

import { markCircularReadAction } from "./actions";

const mocks = vi.hoisted(() => ({ db: null as unknown, session: vi.fn() }));

vi.mock("@/db/client", () => ({ getDb: () => mocks.db }));
vi.mock("@/server/auth/resident-session", () => ({ requireResidentSession: mocks.session }));

const shared = sharedTestDb();
let sql: TestSql;
let circularId: string;

const reads = async () => (await sql.query<{ n: number }>(`select count(*) as n from circular_reads`)).rows[0]?.n;

beforeEach(async () => {
  vi.resetAllMocks();
  const fresh = await shared.fresh();
  sql = fresh.sql;
  mocks.db = fresh.db;
  mocks.session.mockResolvedValue(residentSession());
  await seedPaymentsFixture(sql);
  const admin = { authUserId: ADMIN, userName: "Ana", role: "admin", projectId: P1, projectName: "Proyecto A" } as const;
  const input = circularDraftSchema.parse({ title: "Aviso", body: "Texto", audience: "project", blocks: [], important: false });
  circularId = (await createCircularDraft(fresh.db, admin, input, NOW)).id;
  await publishCircular(fresh.db, admin, circularId, NOW);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("markCircularReadAction", () => {
  it("con la sección bloqueada no registra nada", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(await markCircularReadAction(circularId)).toMatchObject({ ok: false, error: expect.stringContaining("Próximamente") });
    expect(mocks.session).not.toHaveBeenCalled();
    expect(await reads()).toBe(0);
  });

  it("abierta: registra la primera lectura una sola vez; un id inválido o ajeno no", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VERCEL", undefined);
    vi.stubEnv("DATABASE_URL", "mysql://kopro:clave@127.0.0.1:3306/kopro_dev");
    expect(await markCircularReadAction(circularId)).toEqual({ ok: true, data: { first: true } });
    expect(await markCircularReadAction(circularId)).toEqual({ ok: true, data: { first: false } });
    expect(await markCircularReadAction("x")).toEqual({ ok: false, error: "La circular no existe." });
    expect(await markCircularReadAction(crypto.randomUUID())).toEqual({ ok: false, error: "La circular no existe." });
    expect(await reads()).toBe(1);
  });
});
