import { beforeEach, describe, expect, it, vi } from "vitest";

import { sharedTestDb, type TestSql } from "@/test/mariadb";

import type { ResidentSession } from "../auth/resident-session";
import type { Db } from "../auth/types";

import { getCheckoutResult } from "./checkout-result";
import { WompiApiError, type WompiTransaction } from "./wompi/client";

const shared = sharedTestDb();

const P1 = "10000000-0000-4000-8000-000000000001";
const P2 = "10000000-0000-4000-8000-000000000002";
const L1 = "20000000-0000-4000-8000-000000000001";
const L2 = "20000000-0000-4000-8000-000000000002";
const L3 = "20000000-0000-4000-8000-000000000003";
const R1 = "30000000-0000-4000-8000-000000000001";
const R2 = "30000000-0000-4000-8000-000000000002";
const R3 = "30000000-0000-4000-8000-000000000003";
const TX = "1234-1610641025-49201";

let sql: TestSql;
let db: Db;

const session = (over: Partial<ResidentSession> = {}): ResidentSession => ({
  role: "residente",
  dataConsentAccepted: true,
  userName: "Laura",
  sessionId: "50000000-0000-4000-8000-000000000001",
  residentId: R1,
  projectId: P1,
  projectName: "Proyecto A",
  lotId: L1,
  lotLabel: "Manzana 4 · Lote 12",
  ...over,
});

const tx = (over: Partial<WompiTransaction> = {}): WompiTransaction => ({
  id: TX,
  reference: "KP-L1",
  status: "approved",
  statusMessage: null,
  amountInCents: 68_300_000,
  currency: "COP",
  paymentMethodType: "PSE",
  createdAt: new Date("2026-12-18T15:00:00Z"),
  finalizedAt: new Date("2026-12-18T15:01:00Z"),
  ...over,
});

const wompi = (result: WompiTransaction | null) => ({ getTransaction: vi.fn(async () => result) });

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  const hash = (c: string) => c.repeat(64);
  await sql.exec(`
    insert into projects (id, name, nit) values ('${P1}', 'A', '900123456'), ('${P2}', 'B', '900654321');
    insert into lots (id, project_id, block_number, lot_number, area_m2, location) values
      ('${L1}', '${P1}', '4', '12', 100, 'corner'), ('${L2}', '${P1}', '4', '13', 100, 'middle'),
      ('${L3}', '${P2}', '4', '12', 100, 'middle');
    insert into residents (id, project_id, full_name, document_hash, document_last4) values
      ('${R1}', '${P1}', 'Laura', '${hash("a")}', '4050'), ('${R2}', '${P1}', 'Pedro', '${hash("b")}', '1111'),
      ('${R3}', '${P2}', 'Ana', '${hash("c")}', '2222');
    insert into payment_intents (id, project_id, lot_id, resident_id, provider, reference, amount, expires_at) values
      (uuid(), '${P1}', '${L1}', '${R1}', 'wompi', 'KP-L1', 683000, utc_timestamp(3) + interval 30 minute),
      (uuid(), '${P1}', '${L2}', '${R2}', 'wompi', 'KP-L2', 683000, utc_timestamp(3) + interval 30 minute),
      (uuid(), '${P2}', '${L3}', '${R3}', 'wompi', 'KP-P2', 683000, utc_timestamp(3) + interval 30 minute);
  `);
});

const snapshot = async () =>
  JSON.stringify((await sql.query(`select * from payment_intents order by reference`)).rows) +
  JSON.stringify((await sql.query(`select count(*) from payments`)).rows) +
  JSON.stringify((await sql.query(`select count(*) from audit_log`)).rows);

describe("getCheckoutResult", () => {
  it.each([
    ["approved", "approved"],
    ["pending", "pending"],
    ["declined", "declined"],
    ["voided", "declined"],
    ["error", "declined"],
  ] as const)("Wompi %s se muestra como %s", async (status, kind) => {
    const deps = wompi(tx({ status }));
    expect(await getCheckoutResult(db, session(), TX, deps)).toEqual({ kind, reference: "KP-L1", amount: 683_000 });
    expect(deps.getTransaction).toHaveBeenCalledWith(TX);
  });

  it("no registra el pago ni cambia el intento, aunque esté aprobado", async () => {
    const before = await snapshot();
    await getCheckoutResult(db, session(), TX, wompi(tx()));
    expect(await snapshot()).toBe(before);
  });

  it.each([
    ["de otro lote del proyecto", "KP-L2"],
    ["de otro proyecto", "KP-P2"],
    ["sin intento", "KP-NADA"],
  ])("no muestra una transacción %s", async (_, reference) => {
    expect(await getCheckoutResult(db, session(), TX, wompi(tx({ reference })))).toEqual({ kind: "unknown" });
  });

  it("no muestra la transacción de otro residente del mismo lote", async () => {
    const pedro = session({ residentId: R2, userName: "Pedro" });
    expect(await getCheckoutResult(db, pedro, TX, wompi(tx()))).toEqual({ kind: "unknown" });
  });

  it("no confía en una transacción con otro monto o moneda", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await getCheckoutResult(db, session(), TX, wompi(tx({ amountInCents: 100 })))).toEqual({ kind: "unknown" });
    expect(await getCheckoutResult(db, session(), TX, wompi(tx({ currency: "USD" })))).toEqual({ kind: "unknown" });
  });

  it("sin transacción en Wompi o con Wompi caído, no sabe el estado", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await getCheckoutResult(db, session(), TX, wompi(null))).toEqual({ kind: "unknown" });
    const failing = { getTransaction: vi.fn(async () => Promise.reject(new WompiApiError("Wompi respondió 503.", 503))) };
    expect(await getCheckoutResult(db, session(), TX, failing)).toEqual({ kind: "unknown" });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("WompiApiError"));
  });

  it.each([undefined, "", ["a", "b"], "../x", "a b"])("con el id %j no consulta a Wompi", async (id) => {
    const deps = wompi(tx());
    expect(await getCheckoutResult(db, session(), id, deps)).toEqual({ kind: "unknown" });
    expect(deps.getTransaction).not.toHaveBeenCalled();
  });

});
