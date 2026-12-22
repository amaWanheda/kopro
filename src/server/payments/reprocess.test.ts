import { beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN, P1, residentSession, seedPaymentsFixture, TODAY, NOW, TOTAL } from "@/test/payments-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { EVENTS_SECRET, PAID_AT, signedWompiEvent, wompiTransaction } from "@/test/wompi-webhook";

import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { UserError } from "../errors";
import { ForbiddenError } from "../session";

import { BALANCE_UNAVAILABLE } from "./balance";
import { createPaymentIntent } from "./intents";
import { getResidentBalance } from "./lot-fees";
import { reprocessUnappliedPayment } from "./reprocess";
import { startCheckout } from "./start-checkout";
import { handleWompiWebhook } from "./webhook";
import type { WompiTransaction } from "./wompi/client";

const shared = sharedTestDb();

let sql: TestSql;
let db: Db;
let wompi: Map<string, WompiTransaction>;
const getTransaction = vi.fn(async (id: string) => wompi.get(id) ?? null);

const admin = (role: ProjectSession["role"] = "admin"): ProjectSession => ({
  authUserId: ADMIN,
  userName: "Ana",
  role,
  projectId: P1,
  projectName: "Proyecto A",
});

const rows = async <T = Record<string, unknown>>(statement: string) => (await sql.query<T>(statement)).rows;
const count = async (table: string) => (await rows<{ n: number }>(`select count(*) as n from ${table}`))[0]?.n;
const send = (body: string) =>
  handleWompiWebhook(db, body, null, { eventsSecret: EVENTS_SECRET, environment: "sandbox", getTransaction });

/** Wompi registra la transacción y manda el evento con el mismo estado. */
const wompiSays = (tx: WompiTransaction) => {
  wompi.set(tx.id, tx);
  return send(signedWompiEvent({ ...tx, status: tx.status.toUpperCase() }));
};

const approved = wompiTransaction({ id: "tx-1", reference: "KP-1", amountInCents: TOTAL * 100 });
const reprocess = (alertId: string, session = admin()) => reprocessUnappliedPayment(db, session, { alertId }, { getTransaction });

/** Paga el total sin el IBC de noviembre: queda pendiente de aplicar. Devuelve la alerta. */
async function unappliedPayment(): Promise<string> {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await createPaymentIntent(db, residentSession(), { mode: "total" }, { today: TODAY, now: NOW, newReference: () => "KP-1" });
  await sql.exec(`delete from ibc_rates where month = '2026-11-01'`);
  expect(await wompiSays(approved)).toBe(200);
  const [alert] = await rows<{ id: string }>(`select id from payment_alerts where kind = 'unprocessable'`);
  if (!alert) throw new Error("No quedó la alerta.");
  return alert.id;
}

const registerNovemberIbc = () =>
  sql.exec(`insert into ibc_rates (month, rate_pct, recorded_by) values ('2026-11-01', 17.5, '${ADMIN}')`);

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  wompi = new Map();
  getTransaction.mockClear();
  vi.restoreAllMocks();
});

describe("reprocesar un pago pendiente de aplicar", () => {
  it("sin el IBC todavía no aplica; tras registrarlo aplica con la fecha real, cierra la alerta y deja la bitácora", async () => {
    const alertId = await unappliedPayment();

    await expect(reprocess(alertId)).rejects.toThrow(
      new UserError("Aún no se puede aplicar: Falta registrar el IBC certificado de 2026-11."),
    );
    expect(await count("payments")).toBe(0);
    expect(await rows(`select reviewed_at from payment_alerts`)).toEqual([{ reviewed_at: null }]);

    await registerNovemberIbc();
    expect(await reprocess(alertId)).toEqual({ status: "applied", receiptNumber: 1 });
    expect(getTransaction).toHaveBeenLastCalledWith("tx-1");

    // Misma imputación que habría hecho el webhook, con la fecha del pago en Wompi.
    const [payment] = await rows<{ amount: number; paid_at: Date; id: string }>(`select id, amount, paid_at from payments`);
    expect(payment?.amount).toBe(TOTAL);
    expect(payment?.paid_at.toISOString()).toBe(PAID_AT.toISOString());
    expect(await rows(`select cast(sum(interest) as signed) as interest, cast(sum(capital) as signed) as capital from payment_allocations`)).toEqual([
      { interest: 16_600 + 10_002 + 3_618, capital: 3 * 348_000 },
    ]);
    expect(await rows(`select status from payment_intents`)).toEqual([{ status: "approved" }]);
    expect(await rows(`select reviewed_by from payment_alerts`)).toEqual([{ reviewed_by: ADMIN }]);
    expect(await getResidentBalance(db, residentSession(), TODAY)).toMatchObject({ fees: [], total: 0, credit: 0 });

    const audits = await rows<{ action: string; actor_type: string; actor_user_id: string | null }>(
      `select action, actor_type, actor_user_id from audit_log where action in ('payment.approved', 'payment.reprocessed') order by action`,
    );
    expect(audits).toEqual([
      { action: "payment.approved", actor_type: "user", actor_user_id: ADMIN },
      { action: "payment.reprocessed", actor_type: "user", actor_user_id: ADMIN },
    ]);
    // Los parámetros que usó quedan bloqueados.
    expect(await rows(`select kind, date_format(month, '%Y-%m') as month, cast(used_until as char) as used_until from rate_usages order by kind, month`)).toEqual([
      { kind: "ibc", month: "2026-10", used_until: TODAY },
      { kind: "ibc", month: "2026-11", used_until: TODAY },
      { kind: "ibc", month: "2026-12", used_until: TODAY },
      { kind: "late_rate", month: "1900-01", used_until: TODAY },
      { kind: "fee_days", month: "1900-01", used_until: TODAY },
    ]);
  });

  it("reprocesar dos veces (aun en paralelo) aplica el pago una sola vez", async () => {
    const alertId = await unappliedPayment();
    await registerNovemberIbc();

    const results = await Promise.all([reprocess(alertId), reprocess(alertId)]);
    expect(results.map((r) => r.status).sort()).toEqual(["already_applied", "applied"]);
    expect(await reprocess(alertId)).toEqual({ status: "already_applied" });

    expect(await count("payments")).toBe(1);
    expect(await count("receipts")).toBe(1);
    expect(await count("payment_allocations")).toBe(3);
    expect(await rows(`select count(*) as n from audit_log where action = 'payment.approved'`)).toEqual([{ n: 1 }]);
  });

  it("un reintento del webhook no aplica el pago: solo se reprocesa desde el panel", async () => {
    await unappliedPayment();
    await registerNovemberIbc();
    expect(await send(signedWompiEvent({ ...approved, status: "APPROVED" }))).toBe(200);
    expect(await count("payments")).toBe(0);
  });

  it("si Wompi ya no la informa aprobada, no aplica nada, cierra el intento y la alerta", async () => {
    const alertId = await unappliedPayment();
    await registerNovemberIbc();
    wompi.set("tx-1", { ...approved, status: "voided" });
    expect(await reprocess(alertId)).toEqual({ status: "not_approved", transactionStatus: "voided" });
    expect(await count("payments")).toBe(0);
    expect(await rows(`select status from payment_intents`)).toEqual([{ status: "voided" }]);
    expect(await rows(`select reviewed_by from payment_alerts`)).toEqual([{ reviewed_by: ADMIN }]);
  });

  it("si Wompi no responde, no cambia nada y pide intentar de nuevo", async () => {
    const alertId = await unappliedPayment();
    getTransaction.mockRejectedValueOnce(new Error("timeout"));
    await expect(reprocess(alertId)).rejects.toThrow(new UserError("No pudimos consultar Wompi. Intenta de nuevo en unos minutos."));
    expect(await rows(`select reviewed_at from payment_alerts`)).toEqual([{ reviewed_at: null }]);
  });

  it("solo superadmin y admin; solo alertas de pagos pendientes de aplicar del proyecto de la sesión", async () => {
    const alertId = await unappliedPayment();
    await expect(reprocess(alertId, admin("consejo"))).rejects.toThrow(ForbiddenError);
    await expect(reprocess(alertId, admin("contador"))).rejects.toThrow(ForbiddenError);
    await expect(reprocess(alertId, { ...admin(), projectId: "10000000-0000-4000-8000-000000000002" })).rejects.toThrow(
      new UserError("La alerta no existe."),
    );
    await sql.exec(`update payment_alerts set reviewed_at = utc_timestamp(3), reviewed_by = '${ADMIN}' where id = '${alertId}'`);
    await sql.exec(`insert into payment_alerts (id, project_id, lot_id, kind, provider_transaction_id, amount)
      select uuid(), project_id, lot_id, 'credit', 'tx-9', 1000 from payment_alerts limit 1`);
    const [credit] = await rows<{ id: string }>(`select id from payment_alerts where kind = 'credit'`);
    await expect(reprocess(credit?.id ?? "")).rejects.toThrow(new UserError("Esta alerta no es de un pago pendiente de aplicar."));
  });
});

describe("prevención: no se cobra sin poder liquidar la mora", () => {
  const CONFIG = {
    wompi: { publicKey: "pub_test_unit", integritySecret: "test_integrity_unit" },
    redirectUrl: "https://portal.example.co/portal/pagos/resultado",
  };
  const checkout = () =>
    startCheckout(db, residentSession(), { mode: "total" }, { config: () => CONFIG, today: TODAY, now: NOW, newReference: () => "KP-9" });

  it("sin el IBC de un mes, el checkout no deja pagar: mensaje genérico y una sola alerta con el motivo", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await sql.exec(`delete from ibc_rates where month = '2026-11-01'`);

    expect(await checkout()).toEqual({ ok: false, error: BALANCE_UNAVAILABLE });
    expect(await checkout()).toEqual({ ok: false, error: BALANCE_UNAVAILABLE });
    await expect(getResidentBalance(db, residentSession(), TODAY)).rejects.toThrow(BALANCE_UNAVAILABLE);

    expect(await count("payment_intents")).toBe(0);
    expect(await rows(`select kind, reason, provider_transaction_id from payment_alerts`)).toEqual([
      { kind: "missing_parameter", reason: "Falta registrar el IBC certificado de 2026-11.", provider_transaction_id: null },
    ]);
    // El mensaje del residente no dice qué falta.
    expect(BALANCE_UNAVAILABLE).not.toContain("IBC");

    // Revisada la alerta, si vuelve a faltar se abre otra.
    await sql.exec(`update payment_alerts set reviewed_at = utc_timestamp(3), reviewed_by = '${ADMIN}'`);
    await checkout();
    expect(await count("payment_alerts")).toBe(2);
  });

  it("con el IBC registrado, el checkout funciona y no hay alertas", async () => {
    expect((await checkout()).ok).toBe(true);
    expect(await count("payment_alerts")).toBe(0);
  });
});
