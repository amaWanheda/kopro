import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * Aplica las migraciones reales sobre un Postgres en memoria (PGlite) y
 * comprueba las restricciones de dinero y de aislamiento multi-conjunto.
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
    insert into conjuntos (id, name, nit) values
      ('10000000-0000-4000-8000-000000000001', 'Conjunto A', '900123456'),
      ('10000000-0000-4000-8000-000000000002', 'Conjunto B', '900654321');
    insert into units (id, conjunto_id, tower, number) values
      ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '4', '802'),
      ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002', '1', '101');
    insert into residents (id, conjunto_id, full_name, document_hash, document_last4, phone) values
      ('30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'Laura Gómez', '${HASH_A}', '4050', '+573001234567');
    insert into fees (id, conjunto_id, unit_id, period, amount, due_date, assembly_reference, created_by) values
      ('40000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '2026-12-01', 348000, '2026-12-20', 'Acta 12 de 2026', '${ADMIN}');
    insert into payment_attempts (id, conjunto_id, unit_id, provider, reference, amount, status, provider_transaction_id) values
      ('50000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'wompi', 'KP-1', 348000, 'approved', 'wompi-tx-1');
    insert into payments (id, conjunto_id, unit_id, attempt_id, provider, provider_transaction_id, payment_method, amount, paid_at) values
      ('60000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000001', 'wompi', 'wompi-tx-1', 'PSE', 348000, now());
    insert into audit_log (conjunto_id, actor_type, action, entity_type, entity_id) values
      ('10000000-0000-4000-8000-000000000001', 'system', 'payment.approved', 'payment', '60000000-0000-4000-8000-000000000001');
  `);
});

describe("cuotas", () => {
  it("permite una sola cuota por unidad y periodo", async () => {
    await rejects(
      `insert into fees (conjunto_id, unit_id, period, amount, due_date, assembly_reference, created_by)
       values ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '2026-12-01', 348000, '2026-12-20', 'Acta 12', '${ADMIN}')`,
      /fees_unit_period_unique/,
    );
  });

  it("rechaza montos en cero, negativos o con decimales", async () => {
    const insert = (amount: string) =>
      `insert into fees (conjunto_id, unit_id, period, amount, due_date, assembly_reference, created_by)
       values ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '2027-01-01', ${amount}, '2027-01-20', 'Acta 12', '${ADMIN}')`;
    await rejects(insert("0"), /fees_amount_positive/);
    await rejects(insert("-1"), /fees_amount_positive/);
    await rejects(insert("'348000.5'"), /invalid input syntax for type bigint/);
  });

  it("exige que el periodo empiece el día 1", async () => {
    await rejects(
      `insert into fees (conjunto_id, unit_id, period, amount, due_date, assembly_reference, created_by)
       values ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '2027-02-15', 1000, '2027-02-20', 'Acta 12', '${ADMIN}')`,
      /fees_period_first_day/,
    );
  });

  it("no deja colgar una cuota de una unidad de otro conjunto", async () => {
    await rejects(
      `insert into fees (conjunto_id, unit_id, period, amount, due_date, assembly_reference, created_by)
       values ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002', '2027-03-01', 1000, '2027-03-20', 'Acta 12', '${ADMIN}')`,
      /fees_unit_fk/,
    );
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
      insert into adjustments (conjunto_id, unit_id, amount, reason, fee_id, created_by)
      values ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', -48000, 'Cuota cobrada con valor anterior', '40000000-0000-4000-8000-000000000001', '${ADMIN}');
    `);
    await rejects(`update adjustments set amount = -1`, /es inmutable/);
  });

  it("rechaza ajustes en cero o sin motivo", async () => {
    const insert = (amount: number, reason: string) =>
      `insert into adjustments (conjunto_id, unit_id, amount, reason, created_by)
       values ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', ${amount}, '${reason}', '${ADMIN}')`;
    await rejects(insert(0, "x"), /adjustments_amount_not_zero/);
    await rejects(insert(1000, "  "), /adjustments_reason_not_empty/);
  });
});

describe("pagos", () => {
  it("registra cada transacción de la pasarela una sola vez (idempotencia)", async () => {
    await pg.exec(`
      insert into payment_attempts (id, conjunto_id, unit_id, provider, reference, amount)
      values ('50000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'wompi', 'KP-2', 348000);
    `);
    await rejects(
      `insert into payments (conjunto_id, unit_id, attempt_id, provider, provider_transaction_id, payment_method, amount, paid_at)
       values ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '50000000-0000-4000-8000-000000000002', 'wompi', 'wompi-tx-1', 'PSE', 348000, now())`,
      /payments_provider_tx_unique/,
    );
  });

  it("no acepta un intento aprobado sin transacción de la pasarela", async () => {
    await rejects(
      `insert into payment_attempts (conjunto_id, unit_id, provider, reference, amount, status)
       values ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'wompi', 'KP-3', 1000, 'approved')`,
      /payment_attempts_approved_has_tx/,
    );
  });

  it("numera los comprobantes sin repetir dentro del conjunto", async () => {
    await pg.exec(`
      insert into receipts (conjunto_id, payment_id, number)
      values ('10000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000001', 1);
    `);
    await rejects(
      `insert into receipts (conjunto_id, payment_id, number)
       values ('10000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000001', 2)`,
      /receipts_payment_id_unique/,
    );
  });
});

describe("residentes", () => {
  it("no repite la cédula dentro del conjunto", async () => {
    await rejects(
      `insert into residents (conjunto_id, full_name, document_hash, document_last4, phone)
       values ('10000000-0000-4000-8000-000000000001', 'Otra persona', '${HASH_A}', '4050', '+573009999999')`,
      /residents_conjunto_document_unique/,
    );
  });

  it("no guarda la cédula en claro", async () => {
    await rejects(
      `insert into residents (conjunto_id, full_name, document_hash, document_last4, phone)
       values ('10000000-0000-4000-8000-000000000001', 'Pedro', '1020304050', '4050', '+573009999999')`,
      /residents_document_hash_format/,
    );
  });

  it("exige el celular en formato internacional", async () => {
    await rejects(
      `insert into residents (conjunto_id, full_name, document_hash, document_last4, phone)
       values ('10000000-0000-4000-8000-000000000001', 'Pedro', '${HASH_B}', '1111', '3001234567')`,
      /residents_phone_e164/,
    );
  });

  it("no asocia un residente a una unidad de otro conjunto", async () => {
    await rejects(
      `insert into unit_residents (conjunto_id, unit_id, resident_id, relation)
       values ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000001', 'owner')`,
      /unit_residents_unit_fk/,
    );
  });
});

describe("bitácora", () => {
  it("exige el usuario cuando el actor es una persona", async () => {
    await rejects(
      `insert into audit_log (conjunto_id, actor_type, action, entity_type, entity_id)
       values ('10000000-0000-4000-8000-000000000001', 'user', 'fee.created', 'fee', 'x')`,
      /audit_log_actor_consistent/,
    );
  });
});
