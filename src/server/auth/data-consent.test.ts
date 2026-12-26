import { beforeEach, describe, expect, it } from "vitest";

import { ADMIN_CONSENT_VERSION, DATA_CONSENT_VERSION } from "@/config/auth";
import { sharedTestDb, type TestSql } from "@/test/mariadb";

import { acceptDataConsent } from "./data-consent";
import type { Db } from "./types";

const shared = sharedTestDb();

const P1 = "10000000-0000-4000-8000-000000000001";
const P2 = "10000000-0000-4000-8000-000000000002";
const R1 = "30000000-0000-4000-8000-000000000001";
const NOW = new Date("2026-12-26T15:00:00Z");
const PREVIOUS = new Date("2026-03-01T12:00:00Z");
const CEDULA_HASH = "a".repeat(64);
const PHONE = "+573007654321";
const EMAIL = "pedro@correo.co";

let sql: TestSql;
let db: Db;

const accept = (over: Partial<Parameters<typeof acceptDataConsent>[1]> = {}) =>
  acceptDataConsent(db, { projectId: P1, residentId: R1, shownVersion: DATA_CONSENT_VERSION, now: NOW, ...over });

const consent = async () =>
  (
    await sql.query<{ at: Date | null; v: string | null; ch: string | null }>(
      `select data_consent_at as at, data_consent_version as v, data_consent_channel as ch from residents where id = ?`,
      [R1],
    )
  ).rows[0];

const audits = async () =>
  (
    await sql.query<{ action: string; actor_type: string; actor_resident_id: string; before: unknown; after: unknown }>(
      "select action, actor_type, actor_resident_id, `before`, `after` from audit_log order by created_at",
    )
  ).rows.map((r) => ({
    ...r,
    before: typeof r.before === "string" ? (JSON.parse(r.before) as unknown) : r.before,
    after: typeof r.after === "string" ? (JSON.parse(r.after) as unknown) : r.after,
  }));

beforeEach(async () => {
  ({ sql, db } = await shared.fresh());
  await sql.exec(`
    insert into projects (id, name, nit) values ('${P1}', 'Proyecto A', '900123456'), ('${P2}', 'Proyecto B', '900654321');
    insert into residents (id, project_id, full_name, document_hash, document_last4, phone, email) values
      ('${R1}', '${P1}', 'Pedro Ruiz', '${CEDULA_HASH}', '0111', '${PHONE}', '${EMAIL}');
  `);
});

const setPrevious = (version: string, channel: string) =>
  sql.exec(
    `update residents set data_consent_at = '2026-03-01 12:00:00', data_consent_version = '${version}', data_consent_channel = '${channel}' where id = '${R1}'`,
  );

describe("acceptDataConsent", () => {
  it("primera aceptación: guarda fecha, medio portal y versión, y lo audita sin datos personales", async () => {
    expect(await accept()).toBe("accepted");
    const row = await consent();
    expect(row).toMatchObject({ v: DATA_CONSENT_VERSION, ch: "portal" });
    expect(row?.at?.getTime()).toBe(NOW.getTime());

    const rows = await audits();
    expect(rows).toEqual([
      {
        action: "resident.updated",
        actor_type: "resident",
        actor_resident_id: R1,
        before: { dataConsentAt: null, dataConsentVersion: null, dataConsentChannel: null },
        after: { dataConsentAt: NOW.toISOString(), dataConsentVersion: DATA_CONSENT_VERSION, dataConsentChannel: "portal" },
      },
    ]);
    const dump = JSON.stringify(rows);
    for (const value of [CEDULA_HASH, "0111", PHONE, EMAIL]) expect(dump).not.toContain(value);
  });

  it.each([
    ["la versión anterior del ingreso", "ingreso-v1", "portal"],
    ["una registrada por la administración", ADMIN_CONSENT_VERSION, "paper"],
  ])("renueva desde %s y conserva la anterior en audit_log", async (_case, version, channel) => {
    await setPrevious(version, channel);
    expect(await accept()).toBe("accepted");
    expect(await consent()).toMatchObject({ v: DATA_CONSENT_VERSION, ch: "portal" });
    expect(await audits()).toEqual([
      expect.objectContaining({
        before: { dataConsentAt: PREVIOUS.toISOString(), dataConsentVersion: version, dataConsentChannel: channel },
        after: { dataConsentAt: NOW.toISOString(), dataConsentVersion: DATA_CONSENT_VERSION, dataConsentChannel: "portal" },
      }),
    ]);
  });

  it("repetirla no escribe nada", async () => {
    expect(await accept()).toBe("accepted");
    const later = new Date(NOW.getTime() + 3_600_000);
    expect(await accept({ now: later })).toBe("already_accepted");
    expect((await consent())?.at?.getTime()).toBe(NOW.getTime());
    expect(await audits()).toHaveLength(1);
  });

  it("con una versión mostrada que ya no es la vigente, no guarda nada", async () => {
    expect(await accept({ shownVersion: "ingreso-politica-v0" })).toBe("stale_version");
    expect(await consent()).toEqual({ at: null, v: null, ch: null });
    expect(await audits()).toHaveLength(0);
  });

  it("no toca a un residente de otro proyecto", async () => {
    expect(await accept({ projectId: P2 })).toBe("not_found");
    expect(await consent()).toEqual({ at: null, v: null, ch: null });
    expect(await audits()).toHaveLength(0);
  });
});
