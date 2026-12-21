import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * Aplica las migraciones reales sobre un Postgres en memoria (PGlite) y
 * comprueba las restricciones de dinero y de aislamiento multi-proyecto.
 */

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

const ADMIN = "00000000-0000-4000-8000-000000000001";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

let pg: PGlite;

async function rejects(query: string, pattern: RegExp): Promise<void> {
  await expect(pg.query(query)).rejects.toThrow(pattern);
}

beforeAll(async () => {
  pg = new PGlite();
  // En Supabase `auth.users` ya existe; aquí basta con un stub.
  await pg.exec(`
    create schema auth;
    create table auth.users (id uuid primary key, email varchar(255));
    insert into auth.users (id) values ('${ADMIN}');
  `);
  await migrate(drizzle(pg), { migrationsFolder });

  await pg.exec(`
    insert into projects (id, name, nit) values
      ('10000000-0000-4000-8000-000000000001', 'Proyecto A', '900123456'),
      ('10000000-0000-4000-8000-000000000002', 'Proyecto B', '900654321');
    insert into lots (id, project_id, block_number, lot_number, area_m2, location) values
      ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '4', '12', 120.50, 'corner'),
      ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', '1', '1', 98, 'middle');
    insert into residents (id, project_id, full_name, document_hash, document_last4, phone) values
      ('30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'Laura Gómez', '${HASH_A}', '4050', '+573001234567');
    insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by) values
      ('40000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '2026-12-01', 'ordinary', 348000, 'Acta 12 de 2026', '${ADMIN}');
    insert into payment_intents (id, project_id, lot_id, resident_id, provider, reference, amount, status, provider_transaction_id, finalized_at, expires_at) values
      ('50000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', 'wompi', 'KP-1', 348000, 'approved', 'wompi-tx-1', now(), now() + interval '30 minutes');
    insert into payments (id, project_id, lot_id, intent_id, provider, provider_transaction_id, payment_method, amount, paid_at) values
      ('60000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', 'wompi', 'wompi-tx-1', 'PSE', 348000, now());
    insert into audit_log (project_id, actor_type, action, entity_type, entity_id) values
      ('10000000-0000-4000-8000-000000000001', 'system', 'payment.approved', 'payment', '60000000-0000-4000-8000-000000000001');
  `);
});

describe("lotes", () => {
  const insert = (block: string, lot: string, area = "100", location = "middle") =>
    `insert into lots (project_id, block_number, lot_number, area_m2, location)
     values ('10000000-0000-4000-8000-000000000001', '${block}', '${lot}', ${area}, '${location}')`;

  it("no repite manzana y lote dentro del proyecto", async () => {
    await rejects(insert("4", "12"), /lots_project_block_lot_unique/);
  });

  it("exige un formato único de manzana y lote, para no duplicar con otra escritura", async () => {
    await rejects(insert("04", "12"), /lots_block_number_format/);
    await rejects(insert("b", "12"), /lots_block_number_format/);
    await rejects(insert("4", " 12"), /lots_lot_number_format/);
  });

  it("guarda el área como decimal exacto y positivo", async () => {
    const r = await pg.query<{ area_m2: string; status: string }>(
      `select area_m2, status from lots where block_number = '4'`,
    );
    expect(r.rows[0]).toEqual({ area_m2: "120.50", status: "available" });
    await rejects(insert("5", "1", "0"), /lots_area_m2_positive/);
  });

  it("solo acepta esquinero o medianero", async () => {
    await rejects(insert("5", "1", "100", "center"), /lot_location/);
  });
});

describe("cuotas", () => {
  const P = "'10000000-0000-4000-8000-000000000001'";
  const LOT = "'20000000-0000-4000-8000-000000000001'";
  const insert = (period: string, amount: string | number, kind = "ordinary", lot = LOT) =>
    `insert into fees (project_id, lot_id, period, kind, amount, assembly_reference, created_by)
     values (${P}, ${lot}, '${period}', '${kind}', ${amount}, 'Acta 12', '${ADMIN}')`;

  it("permite una sola cuota ordinaria por lote y periodo, y extraordinarias aparte", async () => {
    await rejects(insert("2026-12-01", 348000), /fees_ordinary_lot_period_unique/);
    await pg.exec(insert("2026-12-01", 100000, "extraordinary"));
    await pg.exec(insert("2026-12-01", 50000, "extraordinary"));
  });

  it("exige el tipo de cuota", async () => {
    await rejects(insert("2027-04-01", 1000, "multa"), /fee_kind/);
    await rejects(
      `insert into fees (project_id, lot_id, period, amount, assembly_reference, created_by)
       values (${P}, ${LOT}, '2027-04-01', 1000, 'Acta 12', '${ADMIN}')`,
      /kind/,
    );
  });

  it("rechaza montos en cero, negativos o con decimales", async () => {
    await rejects(insert("2027-01-01", 0), /fees_amount_positive/);
    await rejects(insert("2027-01-01", -1), /fees_amount_positive/);
    await rejects(insert("2027-01-01", "'348000.5'"), /invalid input syntax for type bigint/);
  });

  it("exige que el periodo empiece el día 1", async () => {
    await rejects(insert("2027-02-15", 1000), /fees_period_first_day/);
  });

  it("no deja colgar una cuota de un lote de otro proyecto", async () => {
    await rejects(insert("2027-03-01", 1000, "ordinary", "'20000000-0000-4000-8000-000000000002'"), /fees_lot_fk/);
  });
});

describe("parámetros de mora", () => {
  const update = (set: string) => `update projects set ${set} where id = '10000000-0000-4000-8000-000000000001'`;

  it("la tasa del proyecto es un decimal exacto entre 0 y 100", async () => {
    await pg.exec(update("late_interest_rate_pct = 25.1234"));
    const r = await pg.query<{ v: string }>(`select late_interest_rate_pct::text as v from projects where nit = '900123456'`);
    expect(r.rows[0]?.v).toBe("25.1234");
    await rejects(update("late_interest_rate_pct = 100.5"), /projects_late_interest_rate_range/);
    await rejects(update("late_interest_rate_pct = -1"), /projects_late_interest_rate_range/);
  });

  it("vencimiento del 1 al 28 y gracia desde el vencimiento", async () => {
    await rejects(update("fee_due_day = 0"), /projects_fee_days_range/);
    await rejects(update("fee_grace_day = 29"), /projects_fee_days_range/);
    await rejects(update("fee_due_day = 6, fee_grace_day = 5"), /projects_fee_days_range/);
    await rejects(update("min_partial_payment = 0"), /projects_min_partial_payment_positive/);
  });

  it("vigencia del checkout de 5 a 1440 minutos y margen de reutilización menor que la vigencia", async () => {
    await pg.exec(update("checkout_ttl_minutes = 60, checkout_reuse_margin_minutes = 59"));
    await rejects(update("checkout_ttl_minutes = 4, checkout_reuse_margin_minutes = 0"), /projects_checkout_minutes_range/);
    await rejects(update("checkout_ttl_minutes = 1441"), /projects_checkout_minutes_range/);
    await rejects(update("checkout_ttl_minutes = 30, checkout_reuse_margin_minutes = 30"), /projects_checkout_minutes_range/);
    await rejects(update("checkout_reuse_margin_minutes = -1"), /projects_checkout_minutes_range/);
  });

  it("un IBC por mes, el día 1 y mayor que cero", async () => {
    const insert = (month: string, rate: string) =>
      `insert into ibc_rates (month, rate_pct, recorded_by) values ('${month}', ${rate}, '${ADMIN}')`;
    await pg.exec(insert("2026-12-01", "17.84"));
    await rejects(insert("2026-12-01", "18"), /ibc_rates_pkey/);
    await rejects(insert("2026-11-15", "18"), /ibc_rates_month_first_day/);
    await rejects(insert("2026-10-01", "0"), /ibc_rates_rate_range/);
  });
});

describe("inmutabilidad", () => {
  it.each(["fees", "payments", "audit_log"])("no permite editar ni borrar en %s", async (table) => {
    await rejects(`update ${table} set created_at = now()`, /es inmutable/);
    await rejects(`delete from ${table}`, /es inmutable/);
    await rejects(`truncate ${table} cascade`, /es inmutable/);
  });

  it("corrige con un ajuste, que tampoco se puede editar", async () => {
    await pg.exec(`
      insert into adjustments (project_id, lot_id, amount, reason, fee_id, created_by)
      values ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', -48000, 'Cuota cobrada con valor anterior', '40000000-0000-4000-8000-000000000001', '${ADMIN}');
    `);
    await rejects(`update adjustments set amount = -1`, /es inmutable/);
  });

  it("rechaza ajustes en cero o sin motivo", async () => {
    const insert = (amount: number, reason: string) =>
      `insert into adjustments (project_id, lot_id, amount, reason, created_by)
       values ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', ${amount}, '${reason}', '${ADMIN}')`;
    await rejects(insert(0, "x"), /adjustments_amount_not_zero/);
    await rejects(insert(1000, "  "), /adjustments_reason_not_empty/);
  });
});

describe("pagos", () => {
  it("registra cada transacción de la pasarela una sola vez (idempotencia)", async () => {
    await pg.exec(`
      insert into payment_intents (id, project_id, lot_id, resident_id, provider, reference, amount, expires_at)
      values ('50000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', 'wompi', 'KP-2', 348000, now() + interval '30 minutes');
    `);
    await rejects(
      `insert into payments (project_id, lot_id, intent_id, provider, provider_transaction_id, payment_method, amount, paid_at)
       values ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002', 'wompi', 'wompi-tx-1', 'PSE', 348000, now())`,
      /payments_provider_tx_unique/,
    );
  });

  it("numera los comprobantes sin repetir dentro del proyecto", async () => {
    await pg.exec(`
      insert into receipts (project_id, payment_id, number)
      values ('10000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000001', 1);
    `);
    await rejects(
      `insert into receipts (project_id, payment_id, number)
       values ('10000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000001', 2)`,
      /receipts_payment_id_unique/,
    );
  });
});

describe("webhook: transacciones procesadas, saldos a favor y alertas", () => {
  const P = "'10000000-0000-4000-8000-000000000001'";
  const LOT = "'20000000-0000-4000-8000-000000000001'";
  const PAYMENT = "'60000000-0000-4000-8000-000000000001'";
  const INTENT = "'50000000-0000-4000-8000-000000000001'";

  it("una sola fila por transacción de la pasarela, con estado final, e inmutable", async () => {
    const insert = (tx: string, status = "approved") =>
      `insert into payment_webhook_events (provider, provider_transaction_id, project_id, intent_id, status, outcome)
       values ('wompi', '${tx}', ${P}, ${INTENT}, '${status}', 'applied')`;
    await pg.exec(insert("wompi-tx-1"));
    await rejects(insert("wompi-tx-1", "declined"), /payment_webhook_events_provider_tx_unique/);
    await rejects(insert("wompi-tx-2", "pending"), /payment_webhook_events_final_status/);
    await rejects(
      `insert into payment_webhook_events (provider, provider_transaction_id, status, outcome) values ('wompi', 'x', 'approved', 'applied')`,
      /payment_webhook_events_project_known/,
    );
    await rejects(`update payment_webhook_events set outcome = 'closed'`, /es inmutable/);
    await rejects(`delete from payment_webhook_events`, /es inmutable/);
  });

  it("el saldo a favor es positivo, uno por pago, del mismo lote del pago e inmutable", async () => {
    const insert = (amount: number, lot = LOT) =>
      `insert into lot_credits (project_id, lot_id, payment_id, amount, credited_at) values (${P}, ${lot}, ${PAYMENT}, ${amount}, now())`;
    await rejects(insert(0), /lot_credits_amount_positive/);
    await rejects(insert(1000, "'20000000-0000-4000-8000-000000000002'"), /lot_credits_payment_fk/);
    await pg.exec(insert(1000));
    await rejects(insert(5), /lot_credits_payment_id_unique/);
    await rejects(`update lot_credits set amount = 1`, /es inmutable/);
    await rejects(`delete from lot_credits`, /es inmutable/);
  });

  it("el saldo a favor de un ajuste: exactamente un origen, uno por ajuste y del mismo lote", async () => {
    const ADJ = "'70000000-0000-4000-8000-000000000001'";
    await pg.exec(`insert into adjustments (id, project_id, lot_id, amount, reason, fee_id, created_by)
      values (${ADJ}, ${P}, ${LOT}, -1000, 'Corrección', '40000000-0000-4000-8000-000000000001', '${ADMIN}')`);
    const insert = (payment: string, adjustment: string, lot = LOT, refund = "300, 200") =>
      `insert into lot_credits (project_id, lot_id, payment_id, adjustment_id, amount, refunded_capital, refunded_interest, credited_at)
       values (${P}, ${lot}, ${payment}, ${adjustment}, 500, ${refund}, now())`;
    await rejects(insert("null", "null"), /lot_credits_one_source/);
    await rejects(insert(PAYMENT, ADJ), /lot_credits_one_source/);
    await rejects(insert("null", ADJ, "'20000000-0000-4000-8000-000000000002'"), /lot_credits_adjustment_fk/);
    await rejects(insert("null", "'70000000-0000-4000-8000-000000000099'"), /lot_credits_adjustment_fk/);
    // El de un ajuste lleva su desglose de capital y mora, que suma el monto.
    await rejects(insert("null", ADJ, LOT, "null, null"), /lot_credits_refund_breakdown/);
    await rejects(insert("null", ADJ, LOT, "300, null"), /lot_credits_refund_breakdown/);
    await rejects(insert("null", ADJ, LOT, "300, 100"), /lot_credits_refund_breakdown/);
    await rejects(insert("null", ADJ, LOT, "600, -100"), /lot_credits_refund_breakdown/);
    await pg.exec(insert("null", ADJ));
    await rejects(insert("null", ADJ), /lot_credits_adjustment_id_unique/);
    // El de un pago no lleva desglose.
    await rejects(
      `insert into lot_credits (project_id, lot_id, payment_id, amount, refunded_capital, refunded_interest, credited_at)
       values (${P}, ${LOT}, ${PAYMENT}, 500, 0, 500, now())`,
      /lot_credits_refund_breakdown/,
    );

    // Su alerta: solo de tipo saldo a favor, una por ajuste, sin transacción ni clave.
    const alert = (kind: string, tx = "null") =>
      `insert into payment_alerts (project_id, lot_id, kind, adjustment_id, provider_transaction_id, amount)
       values (${P}, ${LOT}, '${kind}', ${ADJ}, ${tx}, 500)`;
    await rejects(alert("reversal"), /payment_alerts_adjustment_kind/);
    await rejects(alert("credit", "'wompi-tx-7'"), /payment_alerts_subject/);
    await pg.exec(alert("credit"));
    await rejects(alert("credit"), /payment_alerts_adjustment_unique/);
  });

  it("una alerta por tipo y transacción; solo se marca revisada una vez, con quién", async () => {
    const insert = `insert into payment_alerts (project_id, lot_id, kind, provider_transaction_id, amount)
      values (${P}, ${LOT}, 'credit', 'wompi-tx-1', 1000)`;
    await pg.exec(insert);
    await rejects(insert, /payment_alerts_kind_tx_unique/);
    await rejects(`update payment_alerts set reviewed_at = now()`, /payment_alerts_reviewed_consistent/);
    await pg.exec(`update payment_alerts set reviewed_at = now(), reviewed_by = '${ADMIN}'`);
    await rejects(`update payment_alerts set reviewed_at = null, reviewed_by = null`, /ya fue revisada/);
    await rejects(`delete from payment_alerts`, /no se borran/);
  });

  it("una alerta sin transacción lleva clave: una sola abierta por clave; el motivo no cambia", async () => {
    const insert = (key: string | null, tx: string | null = null) =>
      `insert into payment_alerts (project_id, lot_id, kind, provider_transaction_id, dedupe_key, reason)
       values (${P}, ${LOT}, 'missing_parameter', ${tx ? `'${tx}'` : "null"}, ${key ? `'${key}'` : "null"}, 'Falta el IBC')`;
    await rejects(insert(null), /payment_alerts_subject/);
    await rejects(insert("k-1", "wompi-tx-9"), /payment_alerts_subject/);
    await pg.exec(insert("k-1"));
    await rejects(insert("k-1"), /payment_alerts_open_dedupe_unique/);
    await rejects(`update payment_alerts set reason = 'otro' where dedupe_key = 'k-1'`, /solo cambia su revisión/);
    await pg.exec(`update payment_alerts set reviewed_at = now(), reviewed_by = '${ADMIN}' where dedupe_key = 'k-1'`);
    await pg.exec(insert("k-1"));
  });
});

describe("intentos de pago", () => {
  const P = "'10000000-0000-4000-8000-000000000001'";
  const LOT = "'20000000-0000-4000-8000-000000000001'";
  const RES = "'30000000-0000-4000-8000-000000000001'";
  const insert = (cols: string, values: string) =>
    `insert into payment_intents (project_id, lot_id, resident_id, provider, expires_at, ${cols})
     values (${P}, ${LOT}, ${RES}, 'wompi', now() + interval '30 minutes', ${values})`;

  it("no acepta un intento aprobado sin transacción de la pasarela", async () => {
    await rejects(
      insert("reference, amount, status, finalized_at", "'KP-3', 1000, 'approved', now()"),
      /payment_intents_approved_has_tx/,
    );
  });

  it("exige residente, monto entero positivo y una referencia que acepte Wompi", async () => {
    await rejects(
      `insert into payment_intents (project_id, lot_id, provider, reference, amount, expires_at)
       values (${P}, ${LOT}, 'wompi', 'KP-4', 1000, now() + interval '30 minutes')`,
      /resident_id/,
    );
    await rejects(insert("reference, amount", "'KP-4', 0"), /payment_intents_amount_positive/);
    await rejects(insert("reference, amount", "'KP-4', 90071992547410"), /payment_intents_amount_max/);
    await rejects(insert("reference, amount", "'KP-4', '1000.5'"), /invalid input syntax for type bigint/);
    await rejects(insert("reference, amount", "'KP 4', 1000"), /payment_intents_reference_format/);
    await rejects(insert("reference, amount", `'${"a".repeat(256)}', 1000`), /payment_intents_reference_format/);
    await rejects(insert("reference, amount", "'KP-1', 1000"), /payment_intents_reference_unique/);
  });

  it("no cuelga un intento de un lote o residente de otro proyecto", async () => {
    await rejects(
      `insert into payment_intents (project_id, lot_id, resident_id, provider, reference, amount, expires_at)
       values ('10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', ${RES}, 'wompi', 'KP-5', 1000, now() + interval '30 minutes')`,
      /payment_intents_resident_fk/,
    );
  });

  it("la fecha de cierre va con el estado final", async () => {
    await rejects(
      insert("reference, amount, status, provider_transaction_id", "'KP-6', 1000, 'declined', 'tx-6'"),
      /payment_intents_finalized_consistent/,
    );
    await rejects(
      insert("reference, amount, finalized_at", "'KP-6', 1000, now()"),
      /payment_intents_finalized_consistent/,
    );
  });

  it("pasa una sola vez de pendiente a un estado final y no cambia nada más", async () => {
    await pg.exec(insert("id, reference, amount", "'50000000-0000-4000-8000-000000000007', 'KP-7', 5000"));
    const where = "where id = '50000000-0000-4000-8000-000000000007'";
    await rejects(`update payment_intents set amount = 1 ${where}`, /solo cambian el estado/);
    await rejects(`update payment_intents set reference = 'KP-77' ${where}`, /solo cambian el estado/);
    await rejects(`update payment_intents set lot_id = '20000000-0000-4000-8000-000000000002' ${where}`, /solo cambian el estado/);
    await pg.exec(`update payment_intents set provider_transaction_id = 'tx-7' ${where}`);
    await rejects(`update payment_intents set provider_transaction_id = 'tx-8' ${where}`, /no se cambia/);
    await pg.exec(`update payment_intents set status = 'declined', finalized_at = now() ${where}`);
    await rejects(`update payment_intents set status = 'approved' ${where}`, /estado final/);
  });

  it("la imputación prevista es del mismo lote que el intento y no se edita", async () => {
    await pg.exec(`
      insert into lots (id, project_id, block_number, lot_number, area_m2, location)
        values ('20000000-0000-4000-8000-000000000003', ${P}, '9', '9', 100, 'middle');
      insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by)
        values ('40000000-0000-4000-8000-000000000003', ${P}, '20000000-0000-4000-8000-000000000003', '2026-12-01', 'ordinary', 1000, 'Acta 12', '${ADMIN}');
    `);
    const plan = (fee: string, interest = 0, capital = 348000) =>
      `insert into payment_intent_allocations (project_id, lot_id, intent_id, fee_id, interest, capital)
       values (${P}, ${LOT}, '50000000-0000-4000-8000-000000000001', '${fee}', ${interest}, ${capital})`;
    const FEE = "40000000-0000-4000-8000-000000000001";
    await rejects(plan("40000000-0000-4000-8000-000000000003"), /payment_intent_allocations_fee_fk/);
    await rejects(plan(FEE, 0, 0), /payment_intent_allocations_amounts/);
    await rejects(plan(FEE, -1, 10), /payment_intent_allocations_amounts/);
    await pg.exec(plan(FEE, 500, 1000));
    await rejects(plan(FEE), /payment_intent_allocations_intent_id_fee_id_pk/);
    await rejects(`update payment_intent_allocations set interest = 1`, /es inmutable/);
    await rejects(`delete from payment_intent_allocations`, /es inmutable/);
  });

  it("la imputación real va con un pago del mismo lote y no se edita", async () => {
    const PAYMENT = "'60000000-0000-4000-8000-000000000001'";
    const alloc = (lot: string, interest: number, capital: number) =>
      `insert into payment_allocations (project_id, lot_id, payment_id, fee_id, interest, capital)
       values (${P}, ${lot}, ${PAYMENT}, '40000000-0000-4000-8000-000000000001', ${interest}, ${capital})`;
    await rejects(alloc("'20000000-0000-4000-8000-000000000003'", 0, 1), /payment_allocations_payment_fk/);
    await rejects(alloc(LOT, 0, 0), /payment_allocations_amounts/);
    await pg.exec(alloc(LOT, 2000, 346000));
    await rejects(`update payment_allocations set capital = 1`, /es inmutable/);
    await rejects(`truncate payment_allocations`, /es inmutable/);
  });

  it("no se borra", async () => {
    await rejects(`delete from payment_intents`, /no se borran/);
    await rejects(`truncate payment_intents cascade`, /no se borran/);
  });
});

describe("residentes", () => {
  it("no repite la cédula dentro del proyecto", async () => {
    await rejects(
      `insert into residents (project_id, full_name, document_hash, document_last4, phone)
       values ('10000000-0000-4000-8000-000000000001', 'Otra persona', '${HASH_A}', '4050', '+573009999999')`,
      /residents_project_document_unique/,
    );
  });

  it("no guarda la cédula en claro", async () => {
    await rejects(
      `insert into residents (project_id, full_name, document_hash, document_last4, phone)
       values ('10000000-0000-4000-8000-000000000001', 'Pedro', '1020304050', '4050', '+573009999999')`,
      /residents_document_hash_format/,
    );
  });

  it("exige el celular en formato internacional", async () => {
    await rejects(
      `insert into residents (project_id, full_name, document_hash, document_last4, phone)
       values ('10000000-0000-4000-8000-000000000001', 'Pedro', '${HASH_B}', '1111', '3001234567')`,
      /residents_phone_e164/,
    );
  });

  it("no asocia un residente a un lote de otro proyecto", async () => {
    await rejects(
      `insert into lot_residents (project_id, lot_id, resident_id, relation)
       values ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000001', 'owner')`,
      /lot_residents_lot_fk/,
    );
  });
});

describe("bitácora", () => {
  it("exige el usuario cuando el actor es una persona", async () => {
    await rejects(
      `insert into audit_log (project_id, actor_type, action, entity_type, entity_id)
       values ('10000000-0000-4000-8000-000000000001', 'user', 'fee.created', 'fee', 'x')`,
      /audit_log_actor_consistent/,
    );
  });

  it("solo admite acciones sin proyecto para la administración", async () => {
    const insert = (entity: string) =>
      `insert into audit_log (project_id, actor_type, action, entity_type, entity_id)
       values (null, 'system', 'x.y', '${entity}', 'x')`;
    await rejects(insert("payment"), /audit_log_project_required/);
    await pg.exec(insert("staff"));
    await pg.exec(insert("ibc_rate"));
  });
});
