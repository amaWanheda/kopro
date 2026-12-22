import { beforeEach, describe, expect, it, vi } from "vitest";

import { handOverL1ToPedro, NOW, pedroSession, residentSession, seedPaymentsFixture, TODAY, TOTAL } from "@/test/payments-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { EVENTS_SECRET, signedWompiEvent, wompiTransaction } from "@/test/wompi-webhook";

import type { Db } from "../auth/types";

import { createPaymentIntent } from "./intents";
import { getResidentBalance } from "./lot-fees";
import { handleWompiWebhook, reversePayment } from "./webhook";
import type { WompiTransaction } from "./wompi/client";

const shared = sharedTestDb();

let sql: TestSql;
let db: Db;
let wompi: Map<string, WompiTransaction>;
const getTransaction = vi.fn(async (id: string) => wompi.get(id) ?? null);

const rows = async <T = Record<string, unknown>>(statement: string) => (await sql.query<T>(statement)).rows;
const count = async (table: string) => (await rows<{ n: number }>(`select count(*) as n from ${table}`))[0]?.n;
const send = (body: string) =>
  handleWompiWebhook(db, body, null, { eventsSecret: EVENTS_SECRET, environment: "sandbox", getTransaction });
const wompiSays = (tx: WompiTransaction) => {
  wompi.set(tx.id, tx);
  return send(signedWompiEvent({ ...tx, status: tx.status.toUpperCase() }));
};
const intentDeps = (reference: string) => ({ today: TODAY, now: NOW, newReference: () => reference });

const laura = wompiTransaction({ id: "tx-1", reference: "KP-1", amountInCents: 1_000_000 * 100 });
const pedro = wompiTransaction({ id: "tx-2", reference: "KP-2", amountInCents: TOTAL * 100 });
const voided = (tx: WompiTransaction) => ({ ...tx, status: "voided" as const });

/**
 * Laura abona $1.000.000; el lote pasa a Pedro, que paga el total del lote: $74.444 completan la
 * cuota de diciembre y $1.000.000 quedan como saldo a favor.
 */
async function payWithCredit() {
  await createPaymentIntent(db, residentSession(), { mode: "partial", amount: 1_000_000 }, intentDeps("KP-1"));
  await handOverL1ToPedro(sql);
  await createPaymentIntent(db, pedroSession(), { mode: "total" }, intentDeps("KP-2"));
  expect(await wompiSays(laura)).toBe(200);
  expect(await wompiSays(pedro)).toBe(200);
  expect(await getResidentBalance(db, residentSession(), TODAY)).toMatchObject({ total: 0, credit: 1_000_000 });
}

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  wompi = new Map();
  getTransaction.mockClear();
  vi.restoreAllMocks();
});

describe("anulación (VOIDED) de un pago ya aplicado", () => {
  it("un pago con saldo a favor: ajuste inmutable que revierte capital, mora y saldo a favor; el pago no se toca", async () => {
    await payWithCredit();
    const [payment] = await rows<{ id: string; intent_id: string }>(`select id, intent_id from payments where provider_transaction_id = 'tx-2'`);
    const before = await rows(`select * from payments order by provider_transaction_id`);

    expect(await wompiSays(voided(pedro))).toBe(200);

    expect(await rows(`select kind, amount, reversed_interest, reversed_capital, reversed_credit, payment_id, fee_id, created_by from adjustments`)).toEqual([
      {
        kind: "payment_reversal",
        amount: TOTAL,
        reversed_interest: 0,
        reversed_capital: 74_220,
        reversed_credit: 1_000_000,
        payment_id: payment?.id,
        fee_id: null,
        created_by: null,
      },
    ]);
    // El pago, su imputación, su saldo a favor y su comprobante siguen intactos.
    expect(await rows(`select * from payments order by provider_transaction_id`)).toEqual(before);
    expect(await count("lot_credits")).toBe(1);
    expect(await count("receipts")).toBe(2);

    // El saldo del lote (y el portal) vuelve a deber lo que cubría y pierde el saldo a favor.
    expect(await getResidentBalance(db, residentSession(), TODAY)).toMatchObject({
      capital: 74_220,
      interest: 0,
      total: 74_220,
      credit: 0,
    });

    expect(await rows(`select kind, amount, payment_id, intent_id from payment_alerts where kind = 'reversal'`)).toEqual([
      { kind: "reversal", amount: TOTAL, payment_id: payment?.id, intent_id: payment?.intent_id },
    ]);
    const [audit] = await rows<{ actor_type: string; before: unknown; after: Record<string, unknown> }>(
      `select actor_type, \`before\`, \`after\` from audit_log where action = 'payment.reversed'`,
    );
    expect(audit).toMatchObject({
      actor_type: "system",
      before: { transactionStatus: "approved", amount: TOTAL },
      after: { transactionStatus: "voided", reversedInterest: 0, reversedCapital: 74_220, reversedCredit: 1_000_000 },
    });
  });

  it("la mora vuelve a correr desde el vencimiento, como si el pago no se hubiera hecho", async () => {
    await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-1"));
    const total = wompiTransaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100 });
    await wompiSays(total);
    expect(await wompiSays(voided(total))).toBe(200);
    expect(await rows(`select reversed_interest, reversed_capital, reversed_credit from adjustments`)).toEqual([
      { reversed_interest: 16_600 + 10_002 + 3_618, reversed_capital: 3 * 348_000, reversed_credit: 0 },
    ]);
    expect(await getResidentBalance(db, residentSession(), TODAY)).toMatchObject({ total: TOTAL, credit: 0 });
  });

  it("la anulación repetida (aun en paralelo) revierte una sola vez", async () => {
    await payWithCredit();
    wompi.set("tx-2", voided(pedro));
    const event = signedWompiEvent({ ...pedro, status: "VOIDED" });
    expect(await Promise.all([send(event), send(event)])).toEqual([200, 200]);
    expect(await send(event)).toBe(200);
    expect(await reversePayment(db, voided(pedro))).toBe("duplicate");

    expect(await count("adjustments")).toBe(1);
    expect(await rows(`select count(*) as n from payment_alerts where kind = 'reversal'`)).toEqual([{ n: 1 }]);
    expect(await rows(`select count(*) as n from audit_log where action = 'payment.reversed'`)).toEqual([{ n: 1 }]);
    expect(await getResidentBalance(db, residentSession(), TODAY)).toMatchObject({ total: 74_220, credit: 0 });
  });

  it("no confía solo en el evento: si Wompi sigue informándola aprobada, no revierte", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await payWithCredit();
    expect(await send(signedWompiEvent({ ...pedro, status: "VOIDED" }))).toBe(200);
    expect(await count("adjustments")).toBe(0);
  });

  it("si Wompi no responde, 503 para que reintente, sin revertir", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await payWithCredit();
    getTransaction.mockRejectedValueOnce(new Error("timeout"));
    expect(await send(signedWompiEvent({ ...pedro, status: "VOIDED" }))).toBe(503);
    expect(await count("adjustments")).toBe(0);
  });

  it("anulada antes de aplicarse (faltaba el IBC): el intento se cierra como anulado y no se crea ajuste", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-1"));
    await sql.exec(`delete from ibc_rates where month = '2026-11-01'`);
    const total = wompiTransaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100 });
    await wompiSays(total);
    expect(await wompiSays(voided(total))).toBe(200);
    expect(await rows(`select status from payment_intents`)).toEqual([{ status: "voided" }]);
    expect(await count("adjustments")).toBe(0);
    expect(await count("payments")).toBe(0);
  });

  it("la reversión es inmutable y el pago original no se puede borrar ni editar", async () => {
    await payWithCredit();
    await wompiSays(voided(pedro));
    await expect(sql.exec(`update adjustments set amount = 1`)).rejects.toThrow();
    await expect(sql.exec(`delete from adjustments`)).rejects.toThrow();
    await expect(sql.exec(`delete from payments`)).rejects.toThrow();
    await expect(sql.exec(`update payments set amount = 1`)).rejects.toThrow();
  });

  it("la base exige que la reversión sume el pago y esté enlazada a él", async () => {
    await payWithCredit();
    const [p] = await rows<{ id: string; project_id: string; lot_id: string }>(`select id, project_id, lot_id from payments limit 1`);
    const insert = (values: string) =>
      sql.exec(`insert into adjustments (id, project_id, lot_id, kind, amount, reason, payment_id, reversed_interest, reversed_capital, reversed_credit)
        values (uuid(), '${p?.project_id}', '${p?.lot_id}', 'payment_reversal', ${values})`);
    await expect(insert(`100, 'x', '${p?.id}', 0, 50, 0`)).rejects.toThrow(); // no suma
    await expect(insert(`100, 'x', null, 0, 100, 0`)).rejects.toThrow(); // sin pago
    await expect(insert(`100, 'x', '${p?.id}', null, 100, 0`)).rejects.toThrow(); // sin desglose
  });
});
