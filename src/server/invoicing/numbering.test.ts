import { beforeEach, describe, expect, it } from "vitest";

import { insertRange, RANGE } from "@/test/invoicing-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { P1, P2, seedPaymentsFixture } from "@/test/payments-fixture";

import type { Db } from "../auth/types";
import { inTransaction } from "../transaction";

import { InvoicingError } from "./errors";
import { assignInvoiceNumber } from "./numbering";

const shared = sharedTestDb();

let sql: TestSql;
let db: Db;

const DAY = "2026-12-18";
const assign = (projectId = P1, day = DAY) => inTransaction(db, (tx) => assignInvoiceNumber(tx, projectId, day));
const nextNumber = async (id = RANGE) =>
  Number((await sql.query<{ n: number }>(`select next_number as n from invoice_numbering_ranges where id = ?`, [id])).rows[0]?.n);

async function failure(promise: Promise<unknown>): Promise<InvoicingError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof InvoicingError)) throw new Error(`Se esperaba InvoicingError: ${String(error)}`);
  return error;
}

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
});

describe("assignInvoiceNumber", () => {
  it("entrega consecutivos seguidos con el prefijo de la resolución", async () => {
    await insertRange(sql, { from: 990 });
    expect(await assign()).toEqual({ rangeId: RANGE, prefix: "KP", number: 990 });
    expect(await assign()).toEqual({ rangeId: RANGE, prefix: "KP", number: 991 });
    expect(await nextNumber()).toBe(992);
  });

  it("si la transacción se revierte, el consecutivo vuelve a quedar libre (sin huecos)", async () => {
    await insertRange(sql);
    await expect(
      inTransaction(db, async (tx) => {
        await assignInvoiceNumber(tx, P1, DAY);
        throw new Error("falla después de numerar");
      }),
    ).rejects.toThrow("falla después de numerar");
    expect(await nextNumber()).toBe(1);
    expect((await assign()).number).toBe(1);
  });

  it("fuera de una transacción no numera", async () => {
    await insertRange(sql);
    await expect(assignInvoiceNumber(db, P1, DAY)).rejects.toThrow(/dentro de la transacción/);
  });

  it("sin resolución, con la resolución vencida o con el rango agotado: error, y no cambia nada", async () => {
    expect((await failure(assign())).code).toBe("range_missing");

    await insertRange(sql, { validFrom: "2025-01-01", validTo: "2026-11-30" });
    expect((await failure(assign())).code).toBe("range_expired");

    await insertRange(sql, { id: "60000000-0000-4000-8000-000000000002", resolution: "2", from: 1, to: 2, next: 3 });
    expect((await failure(assign())).code).toBe("range_exhausted");
    expect(await nextNumber("60000000-0000-4000-8000-000000000002")).toBe(3);
  });

  it("una resolución futura no sirve hoy", async () => {
    await insertRange(sql, { validFrom: "2027-01-01" });
    expect((await failure(assign())).code).toBe("range_missing");
    expect((await assign(P1, "2027-01-01")).number).toBe(1);
  });

  it("agotada una resolución vigente, sigue con la siguiente; cada proyecto usa las suyas", async () => {
    await insertRange(sql, { from: 1, to: 1 });
    await insertRange(sql, { id: "60000000-0000-4000-8000-000000000002", resolution: "2", prefix: "KQ", from: 50, to: 60 });
    await insertRange(sql, { id: "60000000-0000-4000-8000-000000000003", projectId: P2, resolution: "3", prefix: "KZ" });
    expect(await assign()).toMatchObject({ prefix: "KP", number: 1 });
    expect(await assign()).toMatchObject({ prefix: "KQ", number: 50 });
    expect(await assign(P2)).toMatchObject({ prefix: "KZ", number: 1 });
  });

  it("dos facturas a la vez sobre la misma resolución: consecutivos distintos y seguidos", async () => {
    await insertRange(sql);
    const lock = await sql.hold(`select id from invoice_numbering_ranges where id = '${RANGE}' for update`);
    const running = Promise.all([assign(), assign()]);
    try {
      await lock.waitForWaiters(2);
    } finally {
      await lock.release();
    }
    const numbers = (await running).map((r) => r.number).sort((a, b) => a - b);
    expect(numbers).toEqual([1, 2]);
    expect(await nextNumber()).toBe(3);
  });

  it("la base solo deja subir next_number y no deja borrar la resolución", async () => {
    await insertRange(sql, { next: 5 });
    await expect(sql.exec(`update invoice_numbering_ranges set next_number = 4 where id = '${RANGE}'`)).rejects.toThrow(
      /solo cambia next_number/,
    );
    await expect(sql.exec(`update invoice_numbering_ranges set prefix = 'XX' where id = '${RANGE}'`)).rejects.toThrow(
      /solo cambia next_number/,
    );
    await expect(sql.exec(`update invoice_numbering_ranges set range_to = 5000 where id = '${RANGE}'`)).rejects.toThrow(
      /solo cambia next_number/,
    );
    await expect(sql.exec(`delete from invoice_numbering_ranges where id = '${RANGE}'`)).rejects.toThrow(/inmutable/);
    // Por encima del rango (+1 = agotado) lo impide el check.
    await expect(sql.exec(`update invoice_numbering_ranges set next_number = 1002 where id = '${RANGE}'`)).rejects.toThrow(
      /invoice_numbering_ranges_bounds/,
    );
    await sql.exec(`update invoice_numbering_ranges set next_number = 6 where id = '${RANGE}'`);
    expect(await nextNumber()).toBe(6);
  });
});
