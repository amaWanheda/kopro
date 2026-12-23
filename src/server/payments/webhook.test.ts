import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN,
  DIC,
  L1,
  NOV,
  NOW,
  OCT,
  P1,
  handOverL1ToPedro,
  pedroSession,
  residentSession,
  seedPaymentsFixture,
  TODAY,
  TOTAL,
} from "@/test/payments-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";

import type { Db } from "../auth/types";

import { createPaymentIntent } from "./intents";
import { getResidentBalance } from "./lot-fees";
import { handleWompiWebhook, type WebhookDeps } from "./webhook";
import { WompiApiError, type WompiTransaction } from "./wompi/client";

const shared = sharedTestDb();

const SECRET = "test_events_unit";
const PAID_AT = new Date("2026-12-18T15:10:00.000Z");

let sql: TestSql;
let db: Db;
/** Wompi simulado: lo que responde la API por id de transacción. */
let wompi: Map<string, WompiTransaction>;
let deps: WebhookDeps & { getTransaction: ReturnType<typeof vi.fn> };

const transaction = (over: Partial<WompiTransaction> & { id: string; reference: string; amountInCents: number }): WompiTransaction => ({
  status: "approved",
  statusMessage: null,
  currency: "COP",
  paymentMethodType: "PSE",
  createdAt: NOW,
  finalizedAt: PAID_AT,
  ...over,
});

/** Evento `transaction.updated` firmado como lo documenta Wompi. */
function signedEvent(
  tx: { id: string; reference: string; status: string; amountInCents: number },
  { secret = SECRET, timestamp = 1_797_000_000, environment = "test" } = {},
) {
  const checksum = createHash("sha256")
    .update(`${tx.id}${tx.status}${tx.amountInCents}${timestamp}${secret}`)
    .digest("hex")
    .toUpperCase();
  return JSON.stringify({
    event: "transaction.updated",
    data: {
      transaction: {
        id: tx.id,
        amount_in_cents: tx.amountInCents,
        reference: tx.reference,
        customer_email: "pagador@example.com",
        currency: "COP",
        payment_method_type: "PSE",
        status: tx.status,
      },
    },
    environment,
    signature: { properties: ["transaction.id", "transaction.status", "transaction.amount_in_cents"], checksum },
    timestamp,
    sent_at: "2026-12-18T15:10:05.000Z",
  });
}

/** Wompi registra la transacción y manda el evento firmado con el mismo estado. */
function wompiSays(tx: WompiTransaction) {
  wompi.set(tx.id, tx);
  return signedEvent({ ...tx, status: tx.status.toUpperCase() });
}

const send = (body: string, header: string | null = null) => handleWompiWebhook(db, body, header, deps);

const rows = async <T = Record<string, unknown>>(statement: string) => (await sql.query<T>(statement)).rows;
const count = async (table: string) => (await rows<{ n: number }>(`select count(*) as n from ${table}`))[0]?.n;
const intentDeps = (reference: string) => ({ today: TODAY, now: NOW, newReference: () => reference });

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  wompi = new Map();
  deps = {
    eventsSecret: SECRET,
    environment: "sandbox",
    getTransaction: vi.fn(async (id: string) => wompi.get(id) ?? null),
  };
});

describe("firma y forma del evento", () => {
  it("rechaza una firma inválida con 401, sin consultar Wompi ni escribir nada", async () => {
    await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-1"));
    const tx = transaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100 });
    wompi.set(tx.id, tx);
    expect(await send(signedEvent({ ...tx, status: "APPROVED" }, { secret: "test_events_otro" }))).toBe(401);
    expect(deps.getTransaction).not.toHaveBeenCalled();
    expect(await count("payments")).toBe(0);
    expect(await count("payment_webhook_events")).toBe(0);
  });

  it("un evento con el monto alterado no pasa la firma", async () => {
    const body = JSON.parse(signedEvent({ id: "tx-1", reference: "KP-1", status: "APPROVED", amountInCents: 100 })) as {
      data: { transaction: { amount_in_cents: number } };
    };
    body.data.transaction.amount_in_cents = 999_999_900;
    expect(await send(JSON.stringify(body))).toBe(401);
  });

  it("también verifica el encabezado X-Event-Checksum si llega", async () => {
    const body = signedEvent({ id: "tx-1", reference: "KP-1", status: "APPROVED", amountInCents: 100 });
    expect(await send(body, "A".repeat(64))).toBe(401);
  });

  it("400 si el cuerpo no es un evento", async () => {
    expect(await send("no es json")).toBe(400);
    expect(await send(JSON.stringify({ event: "transaction.updated" }))).toBe(400);
  });

  it("200 sin hacer nada para otros eventos o para eventos de otro ambiente", async () => {
    const other = JSON.parse(signedEvent({ id: "tx-1", reference: "KP-1", status: "APPROVED", amountInCents: 100 })) as Record<string, unknown>;
    expect(await send(JSON.stringify({ ...other, event: "nequi_token.updated" }))).toBe(200);
    expect(await send(signedEvent({ id: "tx-1", reference: "KP-1", status: "APPROVED", amountInCents: 100 }, { environment: "prod" }))).toBe(200);
    expect(deps.getTransaction).not.toHaveBeenCalled();
  });
});

describe("pago aprobado", () => {
  it("pago exacto: cierra el intento, crea el pago, imputa por cuota, numera el comprobante y deja la bitácora", async () => {
    const intent = await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-1"));
    expect(await send(wompiSays(transaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100 })))).toBe(200);

    expect(await rows(`select status, provider_transaction_id from payment_intents`)).toEqual([
      { status: "approved", provider_transaction_id: "tx-1" },
    ]);
    expect(await rows(`select amount, payment_method, paid_at, provider_transaction_id from payments`)).toEqual([
      { amount: TOTAL, payment_method: "PSE", paid_at: PAID_AT, provider_transaction_id: "tx-1" },
    ]);
    expect(await rows(`select fee_id, interest, capital from payment_allocations order by fee_id`)).toEqual([
      { fee_id: OCT, interest: 16_600, capital: 348_000 },
      { fee_id: NOV, interest: 10_002, capital: 348_000 },
      { fee_id: DIC, interest: 3_618, capital: 348_000 },
    ]);
    expect(await rows(`select project_id, number from receipts`)).toEqual([{ project_id: P1, number: 1 }]);
    expect(await count("lot_credits")).toBe(0);
    expect(await count("payment_alerts")).toBe(0);
    expect(await rows(`select outcome, status from payment_webhook_events`)).toEqual([{ outcome: "applied", status: "approved" }]);

    const [audit] = await rows<{ actor_type: string; actor_user_id: string | null; after: Record<string, unknown> }>(
      `select actor_type, actor_user_id, after from audit_log where action = 'payment.approved'`,
    );
    expect(audit).toMatchObject({
      actor_type: "system",
      actor_user_id: null,
      after: { intentId: intent.id, amount: TOTAL, credit: 0, receiptNumber: 1, intentExpired: false, settledAsOf: TODAY },
    });
    expect(JSON.stringify(audit)).not.toContain("pagador@example.com");

    const balance = await getResidentBalance(db, residentSession(), TODAY);
    expect(balance).toMatchObject({ fees: [], total: 0, credit: 0 });
  });

  it("abono parcial: primero toda la mora, luego capital de la más antigua, con la fecha real del pago", async () => {
    await createPaymentIntent(db, residentSession(), { mode: "partial", amount: 400_000 }, intentDeps("KP-1"));
    expect(await send(wompiSays(transaction({ id: "tx-1", reference: "KP-1", amountInCents: 40_000_000 })))).toBe(200);
    expect(await rows(`select fee_id, interest, capital from payment_allocations order by fee_id`)).toEqual([
      { fee_id: OCT, interest: 16_600, capital: 348_000 },
      { fee_id: NOV, interest: 10_002, capital: 21_780 },
      { fee_id: DIC, interest: 3_618, capital: 0 },
    ]);
    const balance = await getResidentBalance(db, residentSession(), TODAY);
    expect(balance.fees.map((f) => [f.feeId, f.capital, f.interest])).toEqual([
      [NOV, 326_220, 0],
      [DIC, 348_000, 0],
    ]);
  });

  it("recalcula con la fecha real: pagado días después del intento, cobra la mora hasta ese día", async () => {
    await createPaymentIntent(db, residentSession(), { mode: "partial", amount: 400_000 }, intentDeps("KP-1"));
    // Se aprueba el 21/12 (PSE demorado): la mora de octubre ya es mayor que la prevista.
    const late = transaction({ id: "tx-1", reference: "KP-1", amountInCents: 40_000_000, finalizedAt: new Date("2026-12-21T15:00:00Z") });
    expect(await send(wompiSays(late))).toBe(200);
    const lines = await rows<{ fee_id: string; interest: number; capital: number }>(
      `select fee_id, interest, capital from payment_allocations order by fee_id`,
    );
    // Más mora en octubre y noviembre que la prevista al 18/12; por eso menos capital de noviembre.
    expect(lines[0]).toMatchObject({ fee_id: OCT, capital: 348_000 });
    expect(lines[0]?.interest).toBeGreaterThan(16_600);
    expect(lines[1]?.fee_id).toBe(NOV);
    expect(lines[1]?.interest).toBeGreaterThan(10_002);
    expect(lines[1]?.capital).toBeLessThan(21_780);
    expect(await rows(`select cast(sum(interest + capital) as signed) as total from payment_allocations`)).toEqual([{ total: 400_000 }]);
  });

  it("acepta el pago aunque el intento ya haya vencido", async () => {
    await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-1"));
    const afterExpiry = new Date("2026-12-18T16:00:00Z"); // venció a las 15:30
    expect(await send(wompiSays(transaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100, finalizedAt: afterExpiry })))).toBe(200);
    expect(await count("payments")).toBe(1);
    const [audit] = await rows<{ after: { intentExpired: boolean } }>(`select after from audit_log where action = 'payment.approved'`);
    expect(audit?.after.intentExpired).toBe(true);
  });

  it("si Wompi no informa la fecha final, usa el timestamp firmado del evento", async () => {
    await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-1"));
    await send(wompiSays(transaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100, finalizedAt: null })));
    expect(await rows(`select paid_at from payments`)).toEqual([{ paid_at: new Date(1_797_000_000 * 1000) }]);
  });

  it("pago con excedente: el sobrante queda como saldo a favor, con alerta y bitácora, y no se aplica solo a la próxima cuota", async () => {
    // Laura y luego Pedro (el lote cambió de residente) pagan el total; el segundo pago sobra completo.
    await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-1"));
    await handOverL1ToPedro(sql);
    await createPaymentIntent(db, pedroSession(), { mode: "total" }, intentDeps("KP-2"));
    expect(await send(wompiSays(transaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100 })))).toBe(200);
    expect(await send(wompiSays(transaction({ id: "tx-2", reference: "KP-2", amountInCents: TOTAL * 100 })))).toBe(200);

    expect(await rows(`select amount from lot_credits`)).toEqual([{ amount: TOTAL }]);
    expect(await rows(`select kind, amount, reviewed_at from payment_alerts`)).toEqual([
      { kind: "credit", amount: TOTAL, reviewed_at: null },
    ]);
    expect(await rows(`select count(*) as n from audit_log where action = 'lot_credit.created'`)).toEqual([{ n: 1 }]);
    expect(await rows(`select number from receipts order by number`)).toEqual([{ number: 1 }, { number: 2 }]);
    expect(await count("payment_allocations")).toBe(3); // el segundo pago no imputa a cuotas
    expect(await getResidentBalance(db, residentSession(), TODAY)).toMatchObject({ fees: [], total: 0, credit: TOTAL });

    // Llega la cuota de enero: el saldo a favor no la cubre solo; la administración decide.
    await sql.exec(`insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by, created_at)
      values (uuid(), '${P1}', '${L1}', '2027-01-01', 'ordinary', 348000, 'Acta 12', '${ADMIN}', '2026-12-20 15:00:00')`);
    expect(await getResidentBalance(db, residentSession(), "2026-12-27")).toMatchObject({
      total: 348_000,
      credit: TOTAL,
    });
  });

  it("el excedente no paga solo cuotas futuras que aún no se cobran: queda completo como saldo a favor", async () => {
    // Cuota de febrero ya generada: vence en más de 5 días, no se cobra hoy.
    await sql.exec(`insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by, created_at)
      values (uuid(), '${P1}', '${L1}', '2027-02-01', 'ordinary', 348000, 'Acta 12', '${ADMIN}', '2026-12-10 15:00:00')`);
    await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-1"));
    await handOverL1ToPedro(sql);
    await createPaymentIntent(db, pedroSession(), { mode: "total" }, intentDeps("KP-2"));
    expect(await send(wompiSays(transaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100 })))).toBe(200);
    expect(await send(wompiSays(transaction({ id: "tx-2", reference: "KP-2", amountInCents: TOTAL * 100 })))).toBe(200);

    expect(await rows(`select amount from lot_credits`)).toEqual([{ amount: TOTAL }]);
    expect(await count("payment_allocations")).toBe(3);
    expect(await getResidentBalance(db, residentSession(), TODAY)).toMatchObject({ total: 0, credit: TOTAL, advance: { amount: 348_000 } });
  });

  it("pago por adelantado: se imputa solo a la siguiente cuota, sin mora ni saldo a favor, y se ofrece la siguiente", async () => {
    await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-1"));
    expect(await send(wompiSays(transaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100 })))).toBe(200);
    const fees = await rows<{ id: string; period: string }>(`
      insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by, created_at)
        values (uuid(), '${P1}', '${L1}', '2027-01-01', 'ordinary', 300000, 'Acta 14', '${ADMIN}', '${NOW.toISOString().replace("T", " ").replace("Z", "")}'),
               (uuid(), '${P1}', '${L1}', '2027-02-01', 'ordinary', 300000, 'Acta 14', '${ADMIN}', '${NOW.toISOString().replace("T", " ").replace("Z", "")}')
        returning id, cast(period as char) as period`);
    const jan = fees.find((f) => f.period === "2027-01-01")!.id;
    const feb = fees.find((f) => f.period === "2027-02-01")!.id;

    const advance = await createPaymentIntent(db, residentSession(), { mode: "advance", feeId: jan }, intentDeps("KP-2"));
    expect(advance.allocation).toEqual([{ feeId: jan, period: "2027-01-01", interest: 0, capital: 300_000 }]);
    expect(await send(wompiSays(transaction({ id: "tx-2", reference: "KP-2", amountInCents: 30_000_000 })))).toBe(200);

    // La imputación real (recalculada por el webhook) coincide con la prevista.
    expect(
      await rows(`select pa.fee_id, pa.interest, pa.capital from payment_allocations pa
        join payments p on p.id = pa.payment_id where p.provider_transaction_id = 'tx-2'`),
    ).toEqual([{ fee_id: jan, interest: 0, capital: 300_000 }]);
    expect(await count("lot_credits")).toBe(0);
    expect(await count("payment_alerts")).toBe(0);

    // Enero queda pagada (ni visible el 27 de diciembre ni adelantable); se ofrece febrero.
    expect(await getResidentBalance(db, residentSession(), "2026-12-27")).toMatchObject({
      fees: [],
      total: 0,
      credit: 0,
      advance: { feeId: feb, amount: 300_000 },
    });
  });

  it("parte del pago completa el saldo y el resto queda a favor", async () => {
    await createPaymentIntent(db, residentSession(), { mode: "partial", amount: 1_000_000 }, intentDeps("KP-1"));
    await handOverL1ToPedro(sql);
    await createPaymentIntent(db, pedroSession(), { mode: "total" }, intentDeps("KP-2"));
    await send(wompiSays(transaction({ id: "tx-1", reference: "KP-1", amountInCents: 100_000_000 })));
    await send(wompiSays(transaction({ id: "tx-2", reference: "KP-2", amountInCents: TOTAL * 100 })));
    expect(await rows(`select amount from lot_credits`)).toEqual([{ amount: 1_000_000 }]);
    expect(await rows(`select cast(sum(interest + capital) as signed) as total from payment_allocations`)).toEqual([{ total: TOTAL }]);
  });
});

describe("idempotencia", () => {
  it("el mismo evento dos veces no hace nada la segunda vez", async () => {
    await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-1"));
    const body = wompiSays(transaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100 }));
    expect(await send(body)).toBe(200);
    const audit = await count("audit_log");
    expect(await send(body)).toBe(200);
    expect(deps.getTransaction).toHaveBeenCalledOnce();
    expect(await count("payments")).toBe(1);
    expect(await count("receipts")).toBe(1);
    expect(await count("audit_log")).toBe(audit);
  });

  it("dos eventos iguales a la vez: un solo pago y un solo comprobante", async () => {
    await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-1"));
    const body = wompiSays(transaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100 }));
    expect(await Promise.all([send(body), send(body), send(body)])).toEqual([200, 200, 200]);
    expect(await count("payments")).toBe(1);
    expect(await count("payment_allocations")).toBe(3);
    expect(await count("receipts")).toBe(1);
    expect(await count("payment_webhook_events")).toBe(1);
    expect(await count("lot_credits")).toBe(0);
  });

  it("si una transacción ya procesada vuelve con otro estado (no una anulación), alerta a la administración", async () => {
    await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-1"));
    await send(wompiSays(transaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100 })));
    const declined = signedEvent({ id: "tx-1", reference: "KP-1", status: "DECLINED", amountInCents: TOTAL * 100 });
    expect(await send(declined)).toBe(200);
    expect(await send(declined)).toBe(200);
    expect(await rows(`select kind from payment_alerts`)).toEqual([{ kind: "status_changed" }]);
    expect(await count("payments")).toBe(1);
  });
});

describe("inconsistencias", () => {
  it("monto distinto en Wompi: no aplica nada, marca el intento, bitácora y alerta", async () => {
    const intent = await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-1"));
    // El evento dice el monto correcto, pero la API (la fuente de verdad) dice otro.
    wompi.set("tx-1", transaction({ id: "tx-1", reference: "KP-1", amountInCents: 100_000 }));
    expect(await send(signedEvent({ id: "tx-1", reference: "KP-1", status: "APPROVED", amountInCents: TOTAL * 100 }))).toBe(200);

    expect(await count("payments")).toBe(0);
    expect(await count("receipts")).toBe(0);
    expect(await rows(`select status, provider_transaction_id from payment_intents`)).toEqual([
      { status: "mismatch", provider_transaction_id: "tx-1" },
    ]);
    expect(await rows(`select kind, amount, expected_amount, intent_id from payment_alerts`)).toEqual([
      { kind: "mismatch", amount: 1_000, expected_amount: TOTAL, intent_id: intent.id },
    ]);
    const [audit] = await rows<{ action: string; actor_type: string }>(
      `select action, actor_type from audit_log where entity_id = '${intent.id}' and action <> 'payment_intent.created'`,
    );
    expect(audit).toEqual({ action: "payment_intent.mismatch", actor_type: "system" });
  });

  it("referencia o moneda distintas en Wompi: tampoco aplica nada", async () => {
    await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-1"));
    wompi.set("tx-1", transaction({ id: "tx-1", reference: "KP-OTRA", amountInCents: TOTAL * 100 }));
    await send(signedEvent({ id: "tx-1", reference: "KP-1", status: "APPROVED", amountInCents: TOTAL * 100 }));
    await createPaymentIntent(db, residentSession(), { mode: "partial", amount: 400_000 }, intentDeps("KP-2"));
    wompi.set("tx-2", transaction({ id: "tx-2", reference: "KP-2", amountInCents: 40_000_000, currency: "USD" }));
    await send(signedEvent({ id: "tx-2", reference: "KP-2", status: "APPROVED", amountInCents: 40_000_000 }));
    expect(await count("payments")).toBe(0);
    expect(await rows(`select kind, amount from payment_alerts order by provider_transaction_id`)).toEqual([
      { kind: "mismatch", amount: TOTAL },
      { kind: "mismatch", amount: null },
    ]);
  });

  it("una referencia que no es de ningún intento se registra y no hace nada más", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await send(wompiSays(transaction({ id: "tx-9", reference: "KP-NADA", amountInCents: 100 })))).toBe(200);
    expect(await rows(`select outcome, project_id from payment_webhook_events`)).toEqual([
      { outcome: "unknown_reference", project_id: null },
    ]);
    expect(await count("payments")).toBe(0);
  });

  it("aprobado para un intento ya cerrado: alerta, sin aplicar", async () => {
    await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-1"));
    await send(wompiSays(transaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100, status: "declined" })));
    await send(wompiSays(transaction({ id: "tx-2", reference: "KP-1", amountInCents: TOTAL * 100 })));
    expect(await count("payments")).toBe(0);
    expect(await rows(`select kind, amount from payment_alerts`)).toEqual([{ kind: "intent_closed", amount: TOTAL }]);
  });
});

describe("rechazado, pendiente y fallas", () => {
  it.each(["declined", "voided", "error"] as const)("%s: cierra el intento con ese estado y no se reutiliza", async (status) => {
    await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-1"));
    expect(await send(wompiSays(transaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100, status })))).toBe(200);
    expect(await rows(`select status, provider_transaction_id from payment_intents`)).toEqual([
      { status, provider_transaction_id: "tx-1" },
    ]);
    expect(await count("payments")).toBe(0);
    expect(await rows(`select count(*) as n from audit_log where action = 'payment_intent.closed'`)).toEqual([{ n: 1 }]);
    const next = await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-2"));
    expect(next).toMatchObject({ reference: "KP-2", reused: false });
  });

  it("pendiente en Wompi: asocia la transacción al intento (ya no se reutiliza) y espera el estado final", async () => {
    await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-1"));
    expect(await send(wompiSays(transaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100, status: "pending" })))).toBe(200);
    expect(await rows(`select status, provider_transaction_id from payment_intents`)).toEqual([
      { status: "pending", provider_transaction_id: "tx-1" },
    ]);
    expect(await count("payment_webhook_events")).toBe(0);
    expect((await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-2"))).reused).toBe(false);

    // Llega el aprobado de la misma transacción: se aplica al intento original.
    expect(await send(wompiSays(transaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100 })))).toBe(200);
    expect(await rows(`select intent_id is not null as ok from payments`)).toEqual([{ ok: 1 }]); // booleano de MariaDB: 1
  });

  it("si Wompi no responde, 503 para que reintente, sin escribir nada", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-1"));
    deps.getTransaction.mockRejectedValueOnce(new WompiApiError("Wompi respondió 500.", 500));
    const body = wompiSays(transaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100 }));
    expect(await send(body)).toBe(503);
    expect(await count("payment_webhook_events")).toBe(0);
    expect(await send(body)).toBe(200);
    expect(await count("payments")).toBe(1);
  });

  it("aprobado sin IBC del mes: 200, queda pendiente de aplicar con el motivo y una sola alerta", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const intent = await createPaymentIntent(db, residentSession(), { mode: "total" }, intentDeps("KP-1"));
    await sql.exec(`delete from ibc_rates where month = '2026-11-01'`);
    const body = wompiSays(transaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100 }));
    expect(await send(body)).toBe(200);
    expect(await send(body)).toBe(200);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("2026-11"));
    expect(await count("payments")).toBe(0);
    expect(await rows(`select kind, amount, reason from payment_alerts`)).toEqual([
      { kind: "unprocessable", amount: TOTAL, reason: "Falta registrar el IBC certificado de 2026-11." },
    ]);
    expect(await rows(`select outcome, status from payment_webhook_events`)).toEqual([{ outcome: "unapplied", status: "approved" }]);
    // El intento sigue pendiente, ya con su transacción: el checkout no lo reutiliza.
    expect(await rows(`select status, provider_transaction_id from payment_intents where id = '${intent.id}'`)).toEqual([
      { status: "pending", provider_transaction_id: "tx-1" },
    ]);
    const audits = await rows<{ action: string }>(`select action from audit_log where action = 'payment.unapplied'`);
    expect(audits).toHaveLength(1);
  });
});
