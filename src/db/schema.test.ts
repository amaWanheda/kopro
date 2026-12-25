import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestDb, type TestDb } from "@/test/mariadb";

import { auditLog, payments } from "./schema";

/**
 * Aplica las migraciones reales sobre una base MariaDB propia de este archivo y
 * comprueba las restricciones de dinero, la inmutabilidad y el aislamiento
 * multi-proyecto.
 */

const ADMIN = "00000000-0000-4000-8000-000000000001";
const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const P = "'10000000-0000-4000-8000-000000000001'";
const LOT = "'20000000-0000-4000-8000-000000000001'";
const OTHER_LOT = "'20000000-0000-4000-8000-000000000002'";
const RES = "'30000000-0000-4000-8000-000000000001'";
const FEE = "40000000-0000-4000-8000-000000000001";
const INTENT = "'50000000-0000-4000-8000-000000000001'";
const PAYMENT = "'60000000-0000-4000-8000-000000000001'";
const IN_30_MINUTES = "now(3) + interval 30 minute";

let testDb: TestDb;

const exec = (statement: string) => testDb.sql.exec(statement);
const rows = async <T>(statement: string) => (await testDb.sql.query<T>(statement)).rows;

async function rejects(statement: string, pattern: RegExp): Promise<void> {
  await expect(exec(statement)).rejects.toThrow(pattern);
}

beforeAll(async () => {
  testDb = await createTestDb();
  await exec(`
    insert into projects (id, name, nit) values
      ('10000000-0000-4000-8000-000000000001', 'Proyecto A', '900123456'),
      ('10000000-0000-4000-8000-000000000002', 'Proyecto B', '900654321');
    insert into users (id, name, email) values ('${ADMIN}', 'Admin', 'admin@demo.test');
    insert into lots (id, project_id, block_number, lot_number, area_m2, location) values
      ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '4', '12', 120.50, 'corner'),
      ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', '1', '1', 98, 'middle');
    insert into residents (id, project_id, full_name, document_hash, document_last4, phone) values
      (${RES}, ${P}, 'Laura Gómez', '${HASH_A}', '4050', '+573001234567');
    insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by) values
      ('${FEE}', ${P}, ${LOT}, '2026-12-01', 'ordinary', 348000, 'Acta 12 de 2026', '${ADMIN}');
    insert into payment_intents (id, project_id, lot_id, resident_id, provider, reference, amount, status, provider_transaction_id, finalized_at, expires_at) values
      (${INTENT}, ${P}, ${LOT}, ${RES}, 'wompi', 'KP-1', 348000, 'approved', 'wompi-tx-1', now(3), ${IN_30_MINUTES});
    insert into payments (id, project_id, lot_id, intent_id, provider, provider_transaction_id, payment_method, amount, paid_at) values
      (${PAYMENT}, ${P}, ${LOT}, ${INTENT}, 'wompi', 'wompi-tx-1', 'PSE', 348000, now(3));
    insert into audit_log (id, project_id, actor_type, action, entity_type, entity_id) values
      (uuid(), ${P}, 'system', 'payment.approved', 'payment', '60000000-0000-4000-8000-000000000001');
  `);
}, 120_000); // Crear la base aplica todas las migraciones: con muchos archivos en paralelo tarda.

afterAll(async () => {
  await testDb?.dispose();
});

describe("tipos de columna", () => {
  it("el dinero es entero: los únicos decimales son el área y las tasas (mora e IVA), y no hay float", async () => {
    const decimals = await rows<{ c: string }>(`
      select concat(table_name, '.', column_name) as c from information_schema.columns
      where table_schema = database() and data_type in ('decimal', 'float', 'double')
      order by c`);
    expect(decimals.map((r) => r.c)).toEqual([
      "credit_note_lines.vat_rate_pct",
      "ibc_notices.official_pct",
      "ibc_notices.recorded_pct",
      "ibc_rates.rate_pct",
      "invoice_lines.vat_rate_pct",
      "lots.area_m2",
      "rate_corrections.rate_pct",
      "vat_rates.rate_pct",
    ]);
    const money = await rows<{ c: string; t: string }>(`
      select concat(table_name, '.', column_name) as c, data_type as t from information_schema.columns
      where table_schema = database()
        and column_name in ('amount', 'balance', 'interest', 'capital', 'expected_amount', 'min_partial_payment',
          'subtotal', 'vat', 'total', 'base')`);
    expect(money.length).toBeGreaterThan(0);
    expect(money.filter((r) => r.t !== "bigint")).toEqual([]);
  });

  it("los UUID son char(36) y las fechas con hora, datetime (UTC, sin el límite de 2038 de timestamp)", async () => {
    const ids = await rows<{ t: string }>(`
      select distinct column_type as t from information_schema.columns
      where table_schema = database() and (column_name = 'id' or column_name like '%\\_id')
        -- \`track_id\`: el trackId que devuelve la DIAN, no un UUID de la app.
        and column_name not in ('provider_transaction_id', 'entity_id', 'track_id')
        and table_name <> '__drizzle_migrations'
        -- Identificadores de la cuenta en Better Auth (\`credential\`), no UUID de la app.
        and concat(table_name, '.', column_name) not in ('accounts.account_id', 'accounts.provider_id')`);
    expect(ids).toEqual([{ t: "char(36)" }]);
    const timestamps = await rows<{ c: string }>(`
      select column_name as c from information_schema.columns
      where table_schema = database() and data_type = 'timestamp'`);
    expect(timestamps).toEqual([]);
  });
});

describe("Drizzle sobre MariaDB", () => {
  it("lee las columnas JSON como objeto, no como texto, y las fechas como Date en UTC", async () => {
    const { db } = testDb;
    const before = { amount: 348000, nested: { ok: true } };
    const [{ id }] = await db
      .insert(auditLog)
      .values({
        projectId: P.slice(1, -1),
        actorType: "system",
        action: "fee.updated",
        entityType: "fee",
        entityId: FEE,
        before,
        after: [1, 2],
      })
      .$returningId();
    // El id lo genera la app (UUID v4), no la base.
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    const [row] = await db.select().from(auditLog).where(eq(auditLog.id, id));
    expect(row?.before).toEqual(before);
    expect(row?.after).toEqual([1, 2]);
    expect(row?.createdAt).toBeInstanceOf(Date);

    // También por la API relacional (modo sin LATERAL).
    const found = await db.query.auditLog.findFirst({ where: eq(auditLog.id, id) });
    expect(found?.before).toEqual(before);

    // Un servidor sin metadatos de JSON (MariaDB < 10.5) lo entrega como texto: también se parsea.
    expect(auditLog.before.mapFromDriverValue(JSON.stringify(before))).toEqual(before);
    expect(auditLog.before.mapFromDriverValue(before)).toEqual(before);
  });

  it("guarda y lee fechas en UTC sin importar la zona de la sesión", async () => {
    const { db } = testDb;
    const [payment] = await db.select().from(payments).where(eq(payments.id, PAYMENT.slice(1, -1)));
    const [utc] = await rows<{ d: string }>(
      `select date_format(paid_at, '%Y-%m-%dT%H:%i:%s.%fZ') as d from payments where id = ${PAYMENT}`,
    );
    expect(payment?.paidAt.toISOString().slice(0, 23)).toBe(utc?.d.slice(0, 23));
  });
});

describe("lotes", () => {
  const insert = (block: string, lot: string, area = "100", location = "middle") =>
    `insert into lots (id, project_id, block_number, lot_number, area_m2, location)
     values (uuid(), ${P}, '${block}', '${lot}', ${area}, '${location}')`;

  it("no repite manzana y lote dentro del proyecto", async () => {
    await rejects(insert("4", "12"), /lots_project_block_lot_unique/);
  });

  it("exige un formato único de manzana y lote (en mayúsculas), para no duplicar con otra escritura", async () => {
    await rejects(insert("04", "12"), /lots_block_number_format/);
    await rejects(insert("b", "12"), /lots_block_number_format/);
    await rejects(insert("4", " 12"), /lots_lot_number_format/);
  });

  it("guarda el área como decimal exacto y positivo", async () => {
    const r = await rows<{ area_m2: string; status: string }>(
      `select area_m2, status from lots where block_number = '4'`,
    );
    expect(r[0]).toEqual({ area_m2: "120.50", status: "available" });
    await rejects(insert("5", "1", "0"), /lots_area_m2_positive/);
  });

  it("solo acepta esquinero o medianero", async () => {
    await rejects(insert("5", "1", "100", "center"), /Data truncated for column 'location'/);
  });
});

describe("cuotas", () => {
  const insert = (period: string, amount: string | number, kind = "ordinary", lot = LOT) =>
    `insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by)
     values (uuid(), ${P}, ${lot}, '${period}', '${kind}', ${amount}, 'Acta 12', '${ADMIN}')`;
  /** Definición de una extraordinaria (`id` de 1 a 9) del proyecto A, o de otro con `project`. */
  const definition = (n: number, period: string, note = "'Reparación de la vía.'", project = P) =>
    `insert into extraordinary_fees (id, project_id, period, amount, note, created_by)
     values ('70000000-0000-4000-8000-00000000000${n}', ${project}, '${period}', 100000, ${note}, '${ADMIN}')`;
  const extra = (n: number, period: string, lot = LOT) =>
    `insert into fees (id, project_id, lot_id, period, kind, amount, extraordinary_fee_id, created_by)
     values (uuid(), ${P}, ${lot}, '${period}', 'extraordinary', 100000, '70000000-0000-4000-8000-00000000000${n}', '${ADMIN}')`;

  it("permite una sola cuota ordinaria por lote y periodo, y extraordinarias aparte", async () => {
    await rejects(insert("2026-12-01", 348000), /fees_ordinary_lot_period_unique/);
    await exec(definition(1, "2026-12-01"));
    await exec(definition(2, "2026-12-01"));
    await exec(extra(1, "2026-12-01"));
    await exec(extra(2, "2026-12-01"));
  });

  it("toda extraordinaria apunta a su definición: del mismo proyecto y periodo, una por lote", async () => {
    await rejects(insert("2026-12-01", 100000, "extraordinary"), /fees_extraordinary_definition/);
    await rejects(
      `insert into fees (id, project_id, lot_id, period, kind, amount, extraordinary_fee_id, created_by)
       values (uuid(), ${P}, ${LOT}, '2026-12-01', 'ordinary', 1000, '70000000-0000-4000-8000-000000000001', '${ADMIN}')`,
      /fees_extraordinary_definition/,
    );
    await rejects(extra(1, "2026-12-01"), /fees_extraordinary_lot_unique/);
    // El periodo de la cuota es el de su definición.
    await exec(definition(6, "2026-12-01"));
    await rejects(extra(6, "2027-01-01"), /fees_extraordinary_fee_fk/);
    await exec(definition(3, "2026-12-01", "'Reparación de la vía.'", "'10000000-0000-4000-8000-000000000002'"));
    await rejects(extra(3, "2026-12-01"), /fees_extraordinary_fee_fk/);
  });

  it("la definición exige una nota de 10 a 500 caracteres, valor positivo y el día 1", async () => {
    await rejects(definition(4, "2026-12-01", "'  Corta   '"), /extraordinary_fees_note_length/);
    await rejects(definition(4, "2026-12-01", `'${"x".repeat(501)}'`), /extraordinary_fees_note_length/);
    await rejects(definition(4, "2026-12-15"), /extraordinary_fees_period_first_day/);
    await rejects(
      `insert into extraordinary_fees (id, project_id, period, amount, note, created_by)
       values (uuid(), ${P}, '2026-12-01', 0, 'Reparación de la vía.', '${ADMIN}')`,
      /extraordinary_fees_amount_positive/,
    );
    await exec(definition(4, "2026-12-01", `'${"x".repeat(500)}'`));
  });

  it("un ajuste de una extraordinaria es manual, a una cuota y no de un cambio de mes", async () => {
    await rejects(
      `insert into adjustments (id, project_id, lot_id, amount, reason, extraordinary_fee_id, created_by)
       values (uuid(), ${P}, ${LOT}, 1000, 'Cambio', '70000000-0000-4000-8000-000000000001', '${ADMIN}')`,
      /adjustments_extraordinary_fee_manual/,
    );
    await exec(`insert into adjustments (id, project_id, lot_id, amount, reason, fee_id, extraordinary_fee_id, created_by)
      values (uuid(), ${P}, ${LOT}, 1000, 'Cambio', '${FEE}', '70000000-0000-4000-8000-000000000001', '${ADMIN}')`);
  });

  it("enlaza la ordinaria a la definición de su mes, creándola si falta", async () => {
    const months = await rows<{ period: string; amount: number }>(
      `select date_format(period, '%Y-%m-%d') as period, amount from fee_months where project_id = ${P}`,
    );
    expect(months).toEqual([{ period: "2026-12-01", amount: 348000 }]);
    // Las extraordinarias no crean definición del mes.
    await exec(definition(5, "2027-05-01"));
    await exec(extra(5, "2027-05-01"));
    expect(await rows(`select 1 from fee_months where period = '2027-05-01'`)).toEqual([]);
  });

  it("exige el tipo de cuota", async () => {
    await rejects(insert("2027-04-01", 1000, "multa"), /Data truncated for column 'kind'/);
    await rejects(
      `insert into fees (id, project_id, lot_id, period, amount, assembly_reference, created_by)
       values (uuid(), ${P}, ${LOT}, '2027-04-01', 1000, 'Acta 12', '${ADMIN}')`,
      /kind/,
    );
  });

  it("rechaza montos en cero o negativos", async () => {
    await rejects(insert("2027-01-01", 0), /fees_amount_positive/);
    await rejects(insert("2027-01-01", -1), /fees_amount_positive/);
  });

  it("exige que el periodo empiece el día 1", async () => {
    await rejects(insert("2027-02-15", 1000), /fees_period_first_day/);
  });

  it("no deja colgar una cuota de un lote de otro proyecto", async () => {
    await rejects(insert("2027-03-01", 1000, "ordinary", OTHER_LOT), /fees_lot_fk/);
    // Y lo que el trigger alcanzó a crear se deshace con la sentencia.
    expect(await rows(`select 1 from fee_months where period = '2027-03-01'`)).toEqual([]);
  });

  it("la multa lleva motivo y la cuota asignada a mitad de mes, un día de su periodo", async () => {
    await rejects(insert("2027-06-01", 1000, "fine"), /fees_fine_reason/);
    await rejects(
      `insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by, assigned_on)
       values (uuid(), ${P}, ${LOT}, '2027-06-01', 'ordinary', 1000, 'Acta 12', '${ADMIN}', '2027-07-01')`,
      /fees_assigned_on_in_period/,
    );
  });
  it("el acta es opcional en ordinarias y extraordinarias, pero no vacía; la multa la exige", async () => {
    await exec(`insert into fees (id, project_id, lot_id, period, kind, amount, created_by)
      values (uuid(), ${P}, ${LOT}, '2027-08-01', 'ordinary', 1000, '${ADMIN}')`);
    await rejects(
      `insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by)
       values (uuid(), ${P}, ${LOT}, '2027-09-01', 'ordinary', 1000, ' ', '${ADMIN}')`,
      /fees_assembly_reference_not_empty/,
    );
    await rejects(
      `insert into fees (id, project_id, lot_id, period, kind, amount, reason, created_by)
       values (uuid(), ${P}, ${LOT}, '2027-08-01', 'fine', 1000, 'Ruido', '${ADMIN}')`,
      /fees_fine_reference/,
    );
  });

});

describe("parámetros de mora", () => {
  const update = (set: string) => `update projects set ${set} where id = ${P}`;

  it("el proyecto ya no guarda una tasa de mora: es siempre 1,5 × IBC del mes", async () => {
    const columns = await rows<{ c: string }>(`
      select column_name as c from information_schema.columns
      where table_schema = database() and table_name = 'projects' and column_name like '%rate%'`);
    expect(columns).toEqual([]);
  });

  it("vencimiento del 1 al 28 y gracia desde el vencimiento", async () => {
    await rejects(update("fee_due_day = 0"), /projects_fee_days_range/);
    await rejects(update("fee_grace_day = 29"), /projects_fee_days_range/);
    await rejects(update("fee_due_day = 6, fee_grace_day = 5"), /projects_fee_days_range/);
    await rejects(update("min_partial_payment = 0"), /projects_min_partial_payment_positive/);
  });

  it("vigencia del checkout de 5 a 1440 minutos y margen de reutilización menor que la vigencia", async () => {
    await exec(update("checkout_ttl_minutes = 60, checkout_reuse_margin_minutes = 59"));
    await rejects(update("checkout_ttl_minutes = 4, checkout_reuse_margin_minutes = 0"), /projects_checkout_minutes_range/);
    await rejects(update("checkout_ttl_minutes = 1441"), /projects_checkout_minutes_range/);
    await rejects(update("checkout_ttl_minutes = 30, checkout_reuse_margin_minutes = 30"), /projects_checkout_minutes_range/);
    await rejects(update("checkout_reuse_margin_minutes = -1"), /projects_checkout_minutes_range/);
  });

  it("un IBC por mes, el día 1 y mayor que cero", async () => {
    const insert = (month: string, rate: string) =>
      `insert into ibc_rates (month, rate_pct, recorded_by) values ('${month}', ${rate}, '${ADMIN}')`;
    await exec(insert("2026-12-01", "17.84"));
    await rejects(insert("2026-12-01", "18"), /Duplicate entry '2026-12-01' for key 'PRIMARY'/);
    await rejects(insert("2026-11-15", "18"), /ibc_rates_month_first_day/);
    await rejects(insert("2026-10-01", "0"), /ibc_rates_rate_range/);
  });

  it("el IBC manual lleva quién lo registró; el automático, resolución, vigencia del mes completo y fecha, sin usuario", async () => {
    const automatic = (month: string, set: { by?: string; resolution?: string; from?: string; to?: string; fetched?: string }) =>
      `insert into ibc_rates (month, rate_pct, source, resolution, valid_from, valid_to, fetched_at, recorded_by) values
        ('${month}', 19.51, 'automatic', ${set.resolution ?? "'1908'"}, ${set.from ?? `'${month}'`},
         ${set.to ?? `last_day('${month}')`}, ${set.fetched ?? "utc_timestamp(3)"}, ${set.by ?? "null"})`;
    await exec(automatic("2026-09-01", {}));
    await rejects(automatic("2026-08-01", { by: `'${ADMIN}'` }), /ibc_rates_source_consistent/);
    await rejects(automatic("2026-08-01", { resolution: "null" }), /ibc_rates_source_consistent/);
    await rejects(automatic("2026-08-01", { fetched: "null" }), /ibc_rates_source_consistent/);
    await rejects(automatic("2026-08-01", { from: "'2026-08-02'" }), /ibc_rates_source_consistent/);
    await rejects(automatic("2026-08-01", { to: "'2026-08-30'" }), /ibc_rates_source_consistent/);
    await rejects(
      `insert into ibc_rates (month, rate_pct, source, recorded_by) values ('2026-08-01', 18, 'manual', null)`,
      /ibc_rates_source_consistent/,
    );
  });

  it("un aviso del IBC por tipo y mes; el de diferencia lleva el valor registrado", async () => {
    const notice = (kind: string, recorded: string) =>
      `insert into ibc_notices (id, kind, month, official_pct, recorded_pct, resolution)
       values (uuid(), '${kind}', '2026-12-01', 19.51, ${recorded}, '1908')`;
    await exec(notice("recorded", "null"));
    await rejects(notice("recorded", "null"), /ibc_notices_kind_month_unique/);
    await rejects(notice("mismatch", "null"), /ibc_notices_kind_consistent/);
    await rejects(notice("recorded", "18"), /ibc_notices_kind_consistent|ibc_notices_kind_month_unique/);
    await exec(notice("mismatch", "18"));
    await rejects(notice("mismatch", "17"), /ibc_notices_kind_month_unique/);
  });

  it("una corrección de IBC rige dentro de su mes; la de tasa, solo con proyecto", async () => {
    const insert = (kind: string, project: string, month: string, from: string) =>
      `insert into rate_corrections (id, kind, project_id, month, rate_pct, effective_from, reason, recorded_by)
       values (uuid(), '${kind}', ${project}, ${month}, 18, '${from}', 'Corrección', '${ADMIN}')`;
    await rejects(insert("ibc", "null", "'2026-12-01'", "2027-01-01"), /rate_corrections_kind_consistent/);
    await rejects(insert("ibc", P, "'2026-12-01'", "2026-12-10"), /rate_corrections_kind_consistent/);
    await rejects(insert("late_rate", "null", "null", "2026-12-10"), /rate_corrections_kind_consistent/);
    await exec(insert("ibc", "null", "'2026-12-01'", "2026-12-31"));
  });

  it("lo que ya usó un pago aplicado no se edita ni se borra: se corrige solo hacia adelante", async () => {
    await exec(`
      insert into rate_usages (payment_id, project_id, kind, month, used_until) values
        (${PAYMENT}, ${P}, 'ibc', '2026-12-01', '2026-12-18'),
        (${PAYMENT}, ${P}, 'fee_days', '1900-01-01', '2026-12-18');
    `);
    await rejects(`update ibc_rates set rate_pct = 18 where month = '2026-12-01'`, /IBC de 2026-12 ya se usó/);
    await rejects(`delete from ibc_rates where month = '2026-12-01'`, /IBC de 2026-12 ya se usó/);
    // Sin cambiar el valor sí se puede (p. ej. quién lo registró).
    await exec(`update ibc_rates set recorded_by = '${ADMIN}' where month = '2026-12-01'`);

    await rejects(update("fee_grace_day = 6"), /días de vencimiento y de gracia ya se usaron/);
    await exec(update("name = 'Proyecto A1'"));

    const correction = (from: string) =>
      `insert into rate_corrections (id, kind, project_id, month, rate_pct, effective_from, reason, recorded_by)
       values (uuid(), 'ibc', null, '2026-12-01', 18, '${from}', 'Resolución corregida', '${ADMIN}')`;
    await rejects(correction("2026-12-18"), /debe regir después del último día ya liquidado/);
    await exec(correction("2026-12-19"));

    const dayCorrection = (from: string) =>
      `insert into fee_day_corrections (id, project_id, effective_from, due_day, grace_day, reason, recorded_by)
       values (uuid(), ${P}, '${from}', 1, 10, 'Acta 13', '${ADMIN}')`;
    await rejects(dayCorrection("2026-12-01"), /debe regir después del último día ya liquidado/);
    await rejects(dayCorrection("2027-01-15"), /fee_day_corrections_first_day/);
    await exec(dayCorrection("2027-01-01"));
  });
});

describe("pagos", () => {
  it("registra cada transacción de la pasarela una sola vez (idempotencia)", async () => {
    await exec(`
      insert into payment_intents (id, project_id, lot_id, resident_id, provider, reference, amount, expires_at)
      values ('50000000-0000-4000-8000-000000000002', ${P}, ${LOT}, ${RES}, 'wompi', 'KP-2', 348000, ${IN_30_MINUTES});
    `);
    await rejects(
      `insert into payments (id, project_id, lot_id, intent_id, provider, provider_transaction_id, payment_method, amount, paid_at)
       values (uuid(), ${P}, ${LOT}, '50000000-0000-4000-8000-000000000002', 'wompi', 'wompi-tx-1', 'PSE', 348000, now(3))`,
      /payments_provider_tx_unique/,
    );
  });

  it("numera los comprobantes sin repetir dentro del proyecto", async () => {
    await exec(
      `insert into receipts (id, project_id, payment_id, number, block_number, lot_number) values (uuid(), ${P}, ${PAYMENT}, 1, '4', '12')`,
    );
    await rejects(
      `insert into receipts (id, project_id, payment_id, number, block_number, lot_number) values (uuid(), ${P}, ${PAYMENT}, 2, '4', '12')`,
      /receipts_payment_id_unique/,
    );
  });

  it("el comprobante guarda manzana y lote con el formato de los lotes", async () => {
    const receipt = (block: string, lot: string) =>
      `insert into receipts (id, project_id, payment_id, number, block_number, lot_number) values (uuid(), ${P}, uuid(), 9, ${block}, ${lot})`;
    await rejects(receipt("null", "'12'"), /block_number/);
    await rejects(receipt("'4'", "null"), /lot_number/);
    await rejects(receipt("'04'", "'12'"), /receipts_block_number_format/);
    await rejects(receipt("'4'", "'a1'"), /receipts_lot_number_format/);
  });
});

describe("ajustes", () => {
  const manual = (amount: number, reason: string, fee = "null") =>
    `insert into adjustments (id, project_id, lot_id, amount, reason, fee_id, created_by)
     values (uuid(), ${P}, ${LOT}, ${amount}, '${reason}', ${fee}, '${ADMIN}')`;

  it("corrige una cuota con un ajuste", async () => {
    await exec(manual(-48000, "Cuota cobrada con valor anterior", `'${FEE}'`));
  });

  it("rechaza ajustes en cero o sin motivo", async () => {
    await rejects(manual(0, "x"), /adjustments_amount_not_zero/);
    await rejects(manual(1000, "  "), /adjustments_reason_not_empty/);
  });

  it("un pago se revierte una sola vez, con su desglose", async () => {
    const reversal = (interest: number) =>
      `insert into adjustments (id, project_id, lot_id, kind, amount, reason, payment_id, reversed_interest, reversed_capital, reversed_credit)
       values (uuid(), ${P}, ${LOT}, 'payment_reversal', 348000, 'Anulada por la pasarela', ${PAYMENT}, ${interest}, 348000 - ${interest}, 0)`;
    await rejects(
      `insert into adjustments (id, project_id, lot_id, kind, amount, reason, payment_id, reversed_interest, reversed_capital, reversed_credit)
       values (uuid(), ${P}, ${LOT}, 'payment_reversal', 348000, 'x', ${PAYMENT}, 0, 1, 0)`,
      /adjustments_kind_consistent/,
    );
    await exec(reversal(0));
    await rejects(reversal(1000), /adjustments_payment_reversal_unique/);
    // Los ajustes manuales del mismo pago no chocan con ese único.
    await exec(`insert into adjustments (id, project_id, lot_id, amount, reason, payment_id, created_by)
      values (uuid(), ${P}, ${LOT}, 10, 'Manual', ${PAYMENT}, '${ADMIN}')`);
    await exec(`insert into adjustments (id, project_id, lot_id, amount, reason, payment_id, created_by)
      values (uuid(), ${P}, ${LOT}, 20, 'Manual', ${PAYMENT}, '${ADMIN}')`);
  });
});

describe("webhook: transacciones procesadas, saldos a favor y alertas", () => {
  it("una sola fila por transacción de la pasarela, con estado final", async () => {
    const insert = (tx: string, status = "approved") =>
      `insert into payment_webhook_events (id, provider, provider_transaction_id, project_id, intent_id, status, outcome)
       values (uuid(), 'wompi', '${tx}', ${P}, ${INTENT}, '${status}', 'applied')`;
    await exec(insert("wompi-tx-1"));
    await rejects(insert("wompi-tx-1", "declined"), /payment_webhook_events_provider_tx_unique/);
    await rejects(insert("wompi-tx-2", "pending"), /payment_webhook_events_final_status/);
    await rejects(
      `insert into payment_webhook_events (id, provider, provider_transaction_id, status, outcome) values (uuid(), 'wompi', 'x', 'approved', 'applied')`,
      /payment_webhook_events_project_known/,
    );
  });

  it("el saldo a favor es positivo, uno por pago y del mismo lote del pago", async () => {
    const insert = (amount: number, lot = LOT) =>
      `insert into lot_credits (id, project_id, lot_id, payment_id, amount, credited_at) values (uuid(), ${P}, ${lot}, ${PAYMENT}, ${amount}, now(3))`;
    await rejects(insert(0), /lot_credits_amount_positive/);
    await rejects(insert(1000, OTHER_LOT), /lot_credits_payment_fk/);
    await exec(insert(1000));
    await rejects(insert(5), /lot_credits_payment_id_unique/);
  });

  it("el saldo a favor de un ajuste: exactamente un origen, uno por ajuste y del mismo lote", async () => {
    const ADJ = "'70000000-0000-4000-8000-000000000001'";
    await exec(`insert into adjustments (id, project_id, lot_id, amount, reason, fee_id, created_by)
      values (${ADJ}, ${P}, ${LOT}, -1000, 'Corrección', '${FEE}', '${ADMIN}')`);
    const insert = (payment: string, adjustment: string, lot = LOT, refund = "300, 200") =>
      `insert into lot_credits (id, project_id, lot_id, payment_id, adjustment_id, amount, refunded_capital, refunded_interest, credited_at)
       values (uuid(), ${P}, ${lot}, ${payment}, ${adjustment}, 500, ${refund}, now(3))`;
    await rejects(insert("null", "null"), /lot_credits_one_source/);
    await rejects(insert(PAYMENT, ADJ), /lot_credits_one_source/);
    await rejects(insert("null", ADJ, OTHER_LOT), /lot_credits_adjustment_fk/);
    await rejects(insert("null", "'70000000-0000-4000-8000-000000000099'"), /lot_credits_adjustment_fk/);
    // El de un ajuste lleva su desglose de capital y mora, que suma el monto.
    await rejects(insert("null", ADJ, LOT, "null, null"), /lot_credits_refund_breakdown/);
    await rejects(insert("null", ADJ, LOT, "300, null"), /lot_credits_refund_breakdown/);
    await rejects(insert("null", ADJ, LOT, "300, 100"), /lot_credits_refund_breakdown/);
    await rejects(insert("null", ADJ, LOT, "600, -100"), /lot_credits_refund_breakdown/);
    await exec(insert("null", ADJ));
    await rejects(insert("null", ADJ), /lot_credits_adjustment_id_unique/);
    // El de un pago no lleva desglose.
    await rejects(
      `insert into lot_credits (id, project_id, lot_id, payment_id, amount, refunded_capital, refunded_interest, credited_at)
       values (uuid(), ${P}, ${LOT}, ${PAYMENT}, 500, 0, 500, now(3))`,
      /lot_credits_refund_breakdown/,
    );

    // Su alerta: solo de tipo saldo a favor, una por ajuste, sin transacción ni clave.
    const alert = (kind: string, tx = "null") =>
      `insert into payment_alerts (id, project_id, lot_id, kind, adjustment_id, provider_transaction_id, amount)
       values (uuid(), ${P}, ${LOT}, '${kind}', ${ADJ}, ${tx}, 500)`;
    await rejects(alert("reversal"), /payment_alerts_adjustment_kind/);
    await rejects(alert("credit", "'wompi-tx-7'"), /payment_alerts_subject/);
    await exec(alert("credit"));
    await rejects(alert("credit"), /payment_alerts_adjustment_unique/);
  });

  it("una alerta por tipo y transacción; solo se marca revisada una vez, con quién", async () => {
    const insert = `insert into payment_alerts (id, project_id, lot_id, kind, provider_transaction_id, amount)
      values (uuid(), ${P}, ${LOT}, 'credit', 'wompi-tx-1', 1000)`;
    const where = "where provider_transaction_id = 'wompi-tx-1'";
    await exec(insert);
    await rejects(insert, /payment_alerts_kind_tx_unique/);
    await rejects(`update payment_alerts set reviewed_at = now(3) ${where}`, /payment_alerts_reviewed_consistent/);
    await rejects(`update payment_alerts set amount = 1 ${where}`, /solo cambia su revisión/);
    await exec(`update payment_alerts set reviewed_at = now(3), reviewed_by = '${ADMIN}' ${where}`);
    await rejects(`update payment_alerts set reviewed_at = null, reviewed_by = null ${where}`, /ya fue revisada/);
    await rejects(`delete from payment_alerts`, /no se borran/);
  });

  it("una alerta sin transacción lleva clave: una sola abierta por clave; el motivo no cambia", async () => {
    const insert = (key: string | null, tx: string | null = null) =>
      `insert into payment_alerts (id, project_id, lot_id, kind, provider_transaction_id, dedupe_key, reason)
       values (uuid(), ${P}, ${LOT}, 'missing_parameter', ${tx ? `'${tx}'` : "null"}, ${key ? `'${key}'` : "null"}, 'Falta el IBC')`;
    await rejects(insert(null), /payment_alerts_subject/);
    await rejects(insert("k-1", "wompi-tx-9"), /payment_alerts_subject/);
    await exec(insert("k-1"));
    await rejects(insert("k-1"), /payment_alerts_open_dedupe_unique/);
    await rejects(`update payment_alerts set reason = 'otro' where dedupe_key = 'k-1'`, /solo cambia su revisión/);
    // Cambiar solo mayúsculas también es un cambio (la comparación es binaria).
    await rejects(`update payment_alerts set reason = 'falta el IBC' where dedupe_key = 'k-1'`, /solo cambia su revisión/);
    await exec(`update payment_alerts set reviewed_at = now(3), reviewed_by = '${ADMIN}' where dedupe_key = 'k-1'`);
    await exec(insert("k-1"));
    await rejects(insert("k-1"), /payment_alerts_open_dedupe_unique/);
  });
});

describe("intentos de pago", () => {
  const insert = (cols: string, values: string) =>
    `insert into payment_intents (id, project_id, lot_id, resident_id, provider, expires_at, ${cols})
     values (uuid(), ${P}, ${LOT}, ${RES}, 'wompi', ${IN_30_MINUTES}, ${values})`;

  it("no acepta un intento aprobado sin transacción de la pasarela", async () => {
    await rejects(
      insert("reference, amount, status, finalized_at", "'KP-3', 1000, 'approved', now(3)"),
      /payment_intents_approved_has_tx/,
    );
  });

  it("exige residente, monto entero positivo y una referencia que acepte Wompi", async () => {
    await rejects(
      `insert into payment_intents (id, project_id, lot_id, provider, reference, amount, expires_at)
       values (uuid(), ${P}, ${LOT}, 'wompi', 'KP-4', 1000, ${IN_30_MINUTES})`,
      /resident_id/,
    );
    await rejects(insert("reference, amount", "'KP-4', 0"), /payment_intents_amount_positive/);
    await rejects(insert("reference, amount", "'KP-4', 90071992547410"), /payment_intents_amount_max/);
    await rejects(insert("reference, amount", "'KP 4', 1000"), /payment_intents_reference_format/);
    await rejects(insert("reference, amount", `'${"a".repeat(256)}', 1000`), /Data too long for column 'reference'/);
    await rejects(insert("reference, amount", "'KP-1', 1000"), /payment_intents_reference_unique/);
  });

  it("vence después de creado", async () => {
    await rejects(
      `insert into payment_intents (id, project_id, lot_id, resident_id, provider, reference, amount, expires_at)
       values (uuid(), ${P}, ${LOT}, ${RES}, 'wompi', 'KP-40', 1000, now(3) - interval 1 minute)`,
      /payment_intents_expires_after_created/,
    );
  });

  it("no cuelga un intento de un lote o residente de otro proyecto", async () => {
    await rejects(
      `insert into payment_intents (id, project_id, lot_id, resident_id, provider, reference, amount, expires_at)
       values (uuid(), '10000000-0000-4000-8000-000000000002', ${OTHER_LOT}, ${RES}, 'wompi', 'KP-5', 1000, ${IN_30_MINUTES})`,
      /payment_intents_resident_fk/,
    );
  });

  it("la fecha de cierre va con el estado final", async () => {
    await rejects(
      insert("reference, amount, status, provider_transaction_id", "'KP-6', 1000, 'declined', 'tx-6'"),
      /payment_intents_finalized_consistent/,
    );
    await rejects(insert("reference, amount, finalized_at", "'KP-6', 1000, now(3)"), /payment_intents_finalized_consistent/);
  });

  it("pasa una sola vez de pendiente a un estado final y no cambia nada más", async () => {
    await exec(
      `insert into payment_intents (id, project_id, lot_id, resident_id, provider, reference, amount, expires_at)
       values ('50000000-0000-4000-8000-000000000007', ${P}, ${LOT}, ${RES}, 'wompi', 'KP-7', 5000, ${IN_30_MINUTES})`,
    );
    const where = "where id = '50000000-0000-4000-8000-000000000007'";
    await rejects(`update payment_intents set amount = 1 ${where}`, /solo cambian el estado/);
    await rejects(`update payment_intents set reference = 'KP-77' ${where}`, /solo cambian el estado/);
    await rejects(`update payment_intents set reference = 'kp-7' ${where}`, /solo cambian el estado/);
    await rejects(`update payment_intents set expires_at = expires_at + interval 1 minute ${where}`, /solo cambian el estado/);
    await rejects(`update payment_intents set lot_id = ${OTHER_LOT} ${where}`, /solo cambian el estado/);
    await exec(`update payment_intents set provider_transaction_id = 'tx-7' ${where}`);
    await rejects(`update payment_intents set provider_transaction_id = 'tx-8' ${where}`, /no se cambia/);
    await exec(`update payment_intents set status = 'declined', finalized_at = now(3), updated_at = now(3) ${where}`);
    await rejects(`update payment_intents set status = 'approved' ${where}`, /ya está en estado final \(declined\)/);
  });

  it("la imputación prevista es del mismo lote que el intento", async () => {
    await exec(`
      insert into lots (id, project_id, block_number, lot_number, area_m2, location)
        values ('20000000-0000-4000-8000-000000000003', ${P}, '9', '9', 100, 'middle');
      insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by)
        values ('40000000-0000-4000-8000-000000000003', ${P}, '20000000-0000-4000-8000-000000000003', '2026-12-01', 'ordinary', 1000, 'Acta 12', '${ADMIN}');
    `);
    const plan = (fee: string, interest = 0, capital = 348000) =>
      `insert into payment_intent_allocations (project_id, lot_id, intent_id, fee_id, interest, capital)
       values (${P}, ${LOT}, ${INTENT}, '${fee}', ${interest}, ${capital})`;
    await rejects(plan("40000000-0000-4000-8000-000000000003"), /payment_intent_allocations_fee_fk/);
    await rejects(plan(FEE, 0, 0), /payment_intent_allocations_amounts/);
    await rejects(plan(FEE, -1, 10), /payment_intent_allocations_amounts/);
    await exec(plan(FEE, 500, 1000));
    await rejects(plan(FEE), /Duplicate entry .* for key 'PRIMARY'/);
  });

  it("la imputación real va con un pago del mismo lote", async () => {
    const alloc = (lot: string, interest: number, capital: number) =>
      `insert into payment_allocations (project_id, lot_id, payment_id, fee_id, interest, capital)
       values (${P}, ${lot}, ${PAYMENT}, '${FEE}', ${interest}, ${capital})`;
    await rejects(alloc("'20000000-0000-4000-8000-000000000003'", 0, 1), /payment_allocations_payment_fk/);
    await rejects(alloc(LOT, 0, 0), /payment_allocations_amounts/);
    await exec(alloc(LOT, 2000, 346000));
  });

  it("no se borra", async () => {
    await rejects(`delete from payment_intents`, /no se borran/);
  });
});

describe("inmutabilidad", () => {
  // Pagos, cargos, ajustes, bitácora y demás registros de dinero (todos con filas a esta altura).
  it.each([
    "fees",
    "payments",
    "receipts",
    "adjustments",
    "audit_log",
    "payment_intent_allocations",
    "payment_allocations",
    "lot_credits",
    "payment_webhook_events",
    "rate_corrections",
    "rate_usages",
    "fee_day_corrections",
  ])("no permite editar ni borrar en %s", async (table) => {
    const [{ n }] = await rows<{ n: number }>(`select count(*) as n from \`${table}\``);
    expect(n).toBeGreaterThan(0);
    const column = table === "rate_usages" ? "used_until" : table.endsWith("allocations") ? "interest" : "project_id";
    await rejects(`update \`${table}\` set \`${column}\` = \`${column}\``, new RegExp(`La tabla ${table} es inmutable: UPDATE`));
    await rejects(`delete from \`${table}\``, new RegExp(`La tabla ${table} es inmutable: DELETE`));
    const [{ after }] = await rows<{ after: number }>(`select count(*) as after from \`${table}\``);
    expect(after).toBe(n);
  });

  it("los triggers no usan DEFINER de otro usuario ni rutinas almacenadas", async () => {
    const definers = await rows<{ d: string }>(
      `select distinct definer as d from information_schema.triggers where trigger_schema = database()`,
    );
    const [{ user }] = await rows<{ user: string }>(`select current_user() as user`);
    expect(definers).toEqual([{ d: user }]);
    expect(await rows(`select 1 from information_schema.routines where routine_schema = database()`)).toEqual([]);
  });
});

describe("residentes", () => {
  const insert = (hash: string, phone = "'+573009999999'") =>
    `insert into residents (id, project_id, full_name, document_hash, document_last4, phone)
     values (uuid(), ${P}, 'Otra persona', '${hash}', '4050', ${phone})`;

  it("no repite la cédula dentro del proyecto entre los activos", async () => {
    await rejects(insert(HASH_A), /residents_project_document_unique/);
  });

  it("la misma persona puede volver tras una baja", async () => {
    await exec(`update residents set deleted_at = now(3), deleted_by = '${ADMIN}' where id = ${RES}`);
    await exec(insert(HASH_A, "null"));
    await rejects(insert(HASH_A), /residents_project_document_unique/);
  });

  it("no guarda la cédula en claro ni en mayúsculas", async () => {
    await rejects(insert("1020304050"), /residents_document_hash_format/);
    await rejects(insert("C".repeat(64)), /residents_document_hash_format/);
  });

  it("exige el celular en formato internacional", async () => {
    await rejects(insert(HASH_B, "'3001234567'"), /residents_phone_e164/);
  });

  it("no asocia un residente a un lote de otro proyecto", async () => {
    await rejects(
      `insert into lot_residents (project_id, lot_id, resident_id, relation) values (${P}, ${OTHER_LOT}, ${RES}, 'owner')`,
      /lot_residents_lot_fk/,
    );
  });
});

describe("bitácora", () => {
  const withActor = (type: string, user: string, resident: string, project = P) =>
    `insert into audit_log (id, project_id, actor_type, actor_user_id, actor_resident_id, action, entity_type, entity_id)
     values (uuid(), ${project}, '${type}', ${user}, ${resident}, 'x.y', 'fee', 'x')`;

  it("exige el usuario cuando el actor es una persona", async () => {
    await rejects(
      `insert into audit_log (id, project_id, actor_type, action, entity_type, entity_id)
       values (uuid(), ${P}, 'user', 'fee.created', 'fee', 'x')`,
      /audit_log_actor_consistent/,
    );
    await rejects(withActor("resident", "null", "null"), /audit_log_actor_consistent/);
    await rejects(withActor("system", `'${ADMIN}'`, "null"), /audit_log_actor_consistent/);
    await rejects(withActor("system", "null", RES), /audit_log_actor_consistent/);
  });

  it("separa el actor de la administración del residente y nunca admite los dos", async () => {
    await exec(withActor("user", `'${ADMIN}'`, "null"));
    await exec(withActor("resident", "null", RES));
    await exec(withActor("system", "null", "null"));
    for (const type of ["user", "resident"]) {
      await rejects(withActor(type, `'${ADMIN}'`, RES), /audit_log_(single_actor|actor_consistent)/);
    }
  });

  it("el actor debe existir: usuario en users y residente del mismo proyecto", async () => {
    const unknown = "'80000000-0000-4000-8000-000000000001'";
    await rejects(withActor("user", unknown, "null"), /audit_log_actor_user_id_users_id_fk/);
    await rejects(withActor("resident", "null", unknown), /audit_log_actor_resident_fk/);
    await rejects(
      withActor("resident", "null", RES, "'10000000-0000-4000-8000-000000000002'"),
      /audit_log_actor_resident_fk/,
    );
  });

  it("no se puede borrar a un usuario ni a un residente que aparecen en la bitácora", async () => {
    await exec(withActor("user", `'${ADMIN}'`, "null"));
    await exec(withActor("resident", "null", RES));
    await rejects(`delete from users where id = '${ADMIN}'`, /audit_log_actor_user_id_users_id_fk|fk/i);
    await rejects(`delete from residents where id = ${RES}`, /audit_log_actor_resident_fk|fk/i);
  });

  it("solo admite acciones sin proyecto para la administración", async () => {
    const insert = (entity: string) =>
      `insert into audit_log (id, project_id, actor_type, action, entity_type, entity_id)
       values (uuid(), null, 'system', 'x.y', '${entity}', 'x')`;
    await rejects(insert("payment"), /audit_log_project_required/);
    await exec(insert("staff"));
    await exec(insert("ibc_rate"));
  });

  it("solo guarda JSON válido", async () => {
    await rejects(
      `insert into audit_log (id, project_id, actor_type, action, entity_type, entity_id, \`after\`)
       values (uuid(), ${P}, 'system', 'x.y', 'fee', 'x', 'no es json')`,
      /audit_log/,
    );
  });
});

describe("intentos de ingreso", () => {
  it("guarda solo HMAC en hexadecimal minúscula", async () => {
    const insert = (hash: string) =>
      `insert into login_attempts (id, scope, key_hash) values (uuid(), 'resident_ip', '${hash}')`;
    await exec(insert(HASH_A));
    await rejects(insert("A".repeat(64)), /login_attempts_key_hash_format/);
    await rejects(insert("10.0.0.1"), /login_attempts_key_hash_format/);
  });
});
