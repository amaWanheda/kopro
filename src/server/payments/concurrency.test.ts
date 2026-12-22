import { beforeEach, describe, expect, it } from "vitest";

import { feeMonthEditConfirmSchema, feeMonthEditSchema } from "@/lib/validation/fees";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { ADMIN, DIC, L1, NOW, P1, residentSession, seedPaymentsFixture, TODAY, TOTAL } from "@/test/payments-fixture";
import { EVENTS_SECRET, signedWompiEvent, wompiTransaction } from "@/test/wompi-webhook";

import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { editFeeMonth, previewFeeMonthEdit } from "../fees";

import { createPaymentIntent } from "./intents";
import { computeLotBalance } from "./lot-fees";
import { handleWompiWebhook } from "./webhook";
import type { WompiTransaction } from "./wompi/client";

/**
 * Carreras reales contra MariaDB: una conexión aparte bloquea la fila del proyecto (el primer
 * bloqueo que toman el webhook y la edición de cuotas), las dos operaciones arrancan y quedan
 * esperando detrás, y al soltarla compiten. El resultado debe ser el de hacerlas una tras otra.
 */
const shared = sharedTestDb();

let sql: TestSql;
let db: Db;
let wompi: Map<string, WompiTransaction>;

const staff: ProjectSession = { authUserId: ADMIN, userName: "Ana", role: "admin", projectId: P1, projectName: "Proyecto A" };
const rows = async <T = Record<string, unknown>>(statement: string) => (await sql.query<T>(statement)).rows;
const count = async (table: string) => (await rows<{ n: number }>(`select count(*) as n from ${table}`))[0]?.n;
const sumOf = async (statement: string) => Number((await rows<{ n: string | null }>(statement))[0]?.n ?? 0);

/** Wompi registra la transacción aprobada; devuelve el evento firmado. */
function approved(id: string, reference: string, amount: number): string {
  const tx = wompiTransaction({ id, reference, amountInCents: amount * 100 });
  wompi.set(tx.id, tx);
  return signedWompiEvent({ ...tx, status: "APPROVED" }, { timestamp: Math.floor(NOW.getTime() / 1000) });
}

const send = (body: string) =>
  handleWompiWebhook(db, body, null, {
    eventsSecret: EVENTS_SECRET,
    environment: "sandbox",
    getTransaction: async (id: string) => wompi.get(id) ?? null,
  });

const intent = (reference: string, input: { mode: "total" } | { mode: "partial"; amount: number }) =>
  createPaymentIntent(db, residentSession(), input, { today: TODAY, now: NOW, newReference: () => reference });

/** Arranca las operaciones con el proyecto bloqueado y las suelta a la vez cuando todas esperan. */
async function race<T extends unknown[]>(operations: { [K in keyof T]: () => Promise<T[K]> }): Promise<T> {
  const lock = await sql.hold(`select id from projects where id = '${P1}' for update`);
  const running = Promise.all(operations.map((operation) => operation()));
  try {
    await lock.waitForWaiters(operations.length);
  } finally {
    await lock.release();
  }
  return (await running) as T;
}

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  wompi = new Map();
});

describe("concurrencia de pagos", () => {
  it("el mismo webhook aprobado dos veces a la vez: un solo pago, un comprobante y una imputación", async () => {
    await intent("KP-1", { mode: "total" });
    const event = approved("tx-1", "KP-1", TOTAL);

    expect(await race([() => send(event), () => send(event)])).toEqual([200, 200]);

    expect(await count("payments")).toBe(1);
    expect(await count("receipts")).toBe(1);
    expect(await count("payment_webhook_events")).toBe(1);
    expect(await sumOf(`select sum(interest + capital) as n from payment_allocations`)).toBe(TOTAL);
    expect(await count("lot_credits")).toBe(0);
    expect(await rows(`select count(*) as n from audit_log where action = 'payment.approved'`)).toEqual([{ n: 1 }]);
    const balance = await computeLotBalance(db, { projectId: P1, lotId: L1 }, TODAY);
    expect(balance.fees).toEqual([]);
    expect(balance.credit).toBe(0);
  });

  it("dos pagos del mismo lote a la vez: no se imputa dos veces la misma deuda; el excedente queda a favor", async () => {
    await intent("KP-1", { mode: "total" });
    await intent("KP-2", { mode: "partial", amount: 400_000 });
    const first = approved("tx-1", "KP-1", TOTAL);
    const second = approved("tx-2", "KP-2", 400_000);

    expect(await race([() => send(first), () => send(second)])).toEqual([200, 200]);

    expect(await count("payments")).toBe(2);
    expect(await rows(`select number from receipts order by number`)).toEqual([{ number: 1 }, { number: 2 }]);
    // La deuda se imputa una sola vez; lo que sobra de los dos pagos queda como saldo a favor.
    expect(await sumOf(`select sum(interest + capital) as n from payment_allocations`)).toBe(TOTAL);
    expect(await sumOf(`select sum(amount) as n from lot_credits where lot_id = '${L1}'`)).toBe(400_000);
    const balance = await computeLotBalance(db, { projectId: P1, lotId: L1 }, TODAY);
    expect(balance.fees).toEqual([]);
    expect(balance.credit).toBe(400_000);
  });

  it("editar la cuota del mes mientras llega un pago: el resultado es el mismo en cualquier orden", async () => {
    await intent("KP-1", { mode: "total" });
    const event = approved("tx-1", "KP-1", TOTAL);
    const input = { period: "2026-12-01", amount: "300.000" };
    const { lots } = await previewFeeMonthEdit(db, staff, feeMonthEditSchema.parse(input), NOW);
    const confirm = feeMonthEditConfirmSchema.parse({ ...input, expectedLots: lots });

    const [status, edit] = await race<[number, { adjusted: number }]>([
      () => send(event),
      () => editFeeMonth(db, staff, confirm, NOW),
    ]);

    expect(status).toBe(200);
    expect(edit.adjusted).toBe(lots);
    expect(await count("payments")).toBe(1);
    expect(await sumOf(`select sum(amount) as n from adjustments where fee_month_id is not null and lot_id = '${L1}'`)).toBe(
      -48_000,
    );
    // Pague antes o después del cambio, Laura queda con diciembre saldado y $48.000 de capital
    // más $499 de mora (3.618 − 3.119) a favor: lo genere la edición o el excedente del pago.
    expect(await sumOf(`select sum(amount) as n from lot_credits where lot_id = '${L1}'`)).toBe(48_499);
    const balance = await computeLotBalance(db, { projectId: P1, lotId: L1 }, TODAY);
    expect(balance.fees.some((f) => f.feeId === DIC)).toBe(false);
    expect(balance.credit).toBe(48_499);
  });
});
