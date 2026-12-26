import { beforeEach, describe, expect, it, vi } from "vitest";

import { DATA_CONSENT_VERSION } from "@/config/auth";
import { DATA_CONSENT_REQUIRED } from "@/lib/validation/login";
import { sharedTestDb, type TestSql } from "@/test/mariadb";

import { acceptDataConsentAction } from "./actions";

const mocks = vi.hoisted(() => ({
  db: null as unknown,
  session: vi.fn(),
  log: vi.fn(),
}));

vi.mock("@/db/client", () => ({ getDb: () => mocks.db }));
vi.mock("@/server/auth/resident-session", () => ({ getResidentSessionPendingConsent: mocks.session }));
vi.mock("@/server/auth/login-service", () => ({ logLoginFailure: mocks.log }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));

const P1 = "10000000-0000-4000-8000-000000000001";
const P2 = "10000000-0000-4000-8000-000000000002";
const R1 = "30000000-0000-4000-8000-000000000001";
const R2 = "30000000-0000-4000-8000-000000000002";

const shared = sharedTestDb();
let sql: TestSql;

const pending = { role: "residente", projectId: P1, residentId: R1, dataConsentAccepted: false };
const consents = async () =>
  (
    await sql.query<{ id: string; v: string | null }>(
      `select id, data_consent_version as v from residents order by id`,
    )
  ).rows;
const auditCount = async () => (await sql.query<{ n: number }>(`select count(*) as n from audit_log`)).rows[0]?.n;

beforeEach(async () => {
  vi.resetAllMocks();
  const fresh = await shared.fresh();
  sql = fresh.sql;
  mocks.db = fresh.db;
  mocks.session.mockResolvedValue(pending);
  await sql.exec(`
    insert into projects (id, name, nit) values ('${P1}', 'Proyecto A', '900123456'), ('${P2}', 'Proyecto B', '900654321');
    insert into residents (id, project_id, full_name, document_hash, document_last4) values
      ('${R1}', '${P1}', 'Pedro Ruiz', '${"a".repeat(64)}', '0111'),
      ('${R2}', '${P2}', 'Laura Gómez', '${"b".repeat(64)}', '4050');
  `);
});

describe("acceptDataConsentAction", () => {
  it("con la casilla y la versión vigente, guarda la del residente de la sesión y va al portal", async () => {
    // Un residentId o projectId enviados por el cliente se ignoran.
    await expect(
      acceptDataConsentAction({ accepted: true, version: DATA_CONSENT_VERSION, residentId: R2, projectId: P2 }),
    ).rejects.toThrow("redirect:/portal");
    expect(await consents()).toEqual([
      { id: R1, v: DATA_CONSENT_VERSION },
      { id: R2, v: null },
    ]);
  });

  it.each([
    ["sin la casilla", { version: DATA_CONSENT_VERSION }],
    ["con la casilla sin marcar", { accepted: false, version: DATA_CONSENT_VERSION }],
    ["con un valor que no es true", { accepted: "on", version: DATA_CONSENT_VERSION }],
  ])("%s, se rechaza y no guarda nada", async (_case, input) => {
    expect(await acceptDataConsentAction(input)).toEqual({ error: DATA_CONSENT_REQUIRED });
    expect(await consents()).toEqual([
      { id: R1, v: null },
      { id: R2, v: null },
    ]);
    expect(await auditCount()).toBe(0);
  });

  it("con otra versión, no guarda nada y pide leer la nueva", async () => {
    const result = await acceptDataConsentAction({ accepted: true, version: "ingreso-politica-v0" });
    expect(result).toMatchObject({ stale: true, error: expect.stringContaining("Lee la versión nueva") });
    expect(await consents()).toEqual([
      { id: R1, v: null },
      { id: R2, v: null },
    ]);
    expect(await auditCount()).toBe(0);
  });

  it("sin sesión, lleva al ingreso sin guardar nada", async () => {
    mocks.session.mockResolvedValue(null);
    await expect(acceptDataConsentAction({ accepted: true, version: DATA_CONSENT_VERSION })).rejects.toThrow(
      /^redirect:\/$/,
    );
    expect(await auditCount()).toBe(0);
  });

  it("si ya la había aceptado, va al portal sin escribir", async () => {
    mocks.session.mockResolvedValue({ ...pending, dataConsentAccepted: true });
    await expect(acceptDataConsentAction({ accepted: true, version: DATA_CONSENT_VERSION })).rejects.toThrow(
      "redirect:/portal",
    );
    expect(await auditCount()).toBe(0);
  });
});
