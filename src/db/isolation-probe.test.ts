import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestDb, type TestDb } from "@/test/mariadb-db";

import { describeDbError, probeIsolation } from "./isolation-probe";

describe("descripción de errores de la base", () => {
  it("muestra paso a paso code, errno y sqlState de la cadena cause, sin SQL ni datos", () => {
    const server = Object.assign(new Error("Duplicate entry '1000000001' for key 'doc'"), {
      code: "ER_DUP_ENTRY",
      errno: 1062,
      sqlState: "23000",
    });
    const drizzleError = new Error("Failed query: insert into residents values (?)\nparams: 1000000001", { cause: server });
    drizzleError.name = "DrizzleQueryError";

    const text = describeDbError(drizzleError);
    expect(text).toBe("DrizzleQueryError ← causa: Error (code ER_DUP_ENTRY, errno 1062, sqlState 23000)");
    expect(text).not.toMatch(/insert|1000000001|Duplicate/);
  });

  it("con un errno que mysql2 no conoce (p. ej. propio de ProxySQL) muestra errno y sqlState", () => {
    const proxy = Object.assign(new Error("mensaje del proxy"), { errno: 9006, sqlState: "HY000" });
    expect(describeDbError(proxy)).toBe("Error (errno 9006, sqlState HY000)");
  });

  it("nunca dice «desconocido»", () => {
    expect(describeDbError(new Error("x"))).toBe("Error");
    expect(describeDbError("texto")).toBe("valor lanzado de tipo string");
    expect(describeDbError(undefined)).not.toMatch(/desconocido/);
  });
});

describe("medición del aislamiento (MariaDB local)", () => {
  let testDb: TestDb;

  beforeAll(async () => {
    testDb = await createTestDb();
  }, 120_000); // como `sharedTestDb`: crear la base con todas las migraciones tarda bajo carga
  afterAll(async () => {
    await testDb.dispose();
  });

  async function probeTables(): Promise<string[]> {
    const { rows } = await testDb.sql.query<{ name: string }>(
      `select table_name as name from information_schema.tables
       where table_schema = database() and table_name like 'db\\_check\\_%'`,
    );
    return rows.map((r) => r.name);
  }

  it("distingue REPEATABLE READ (control) de READ COMMITTED (app y SET SESSION) y borra su tabla", async () => {
    const result = await probeIsolation(testDb.db.$client, { rounds: 2 });

    expect(result.setup).toBeNull();
    expect(result.cleanupError).toBeNull();
    expect(result.table).toMatch(/^db_check_[0-9a-f]{16}$/);
    expect(result.measurements).toEqual([
      { ok: true, mode: "control", rounds: ["REPEATABLE READ", "REPEATABLE READ"] },
      { ok: true, mode: "app", rounds: ["READ COMMITTED", "READ COMMITTED"] },
      { ok: true, mode: "session", rounds: ["READ COMMITTED", "READ COMMITTED"] },
    ]);
    expect(await probeTables()).toEqual([]);
  });

  it("SET SESSION deja el nivel de la sesión como estaba en las conexiones del pool", async () => {
    await probeIsolation(testDb.db.$client, { rounds: 2 });
    const pool = testDb.db.$client.promise();
    const conns = await Promise.all([pool.getConnection(), pool.getConnection(), pool.getConnection()]);
    try {
      for (const conn of conns) {
        const [rows] = await conn.query("select @@session.transaction_isolation as level");
        expect(rows).toEqual([{ level: "REPEATABLE-READ" }]);
      }
    } finally {
      for (const conn of conns) conn.release();
    }
  });

  it("si un paso falla, indica cuál con su error y borra la tabla igualmente", async () => {
    const result = await probeIsolation(testDb.db.$client, {
      rounds: 1,
      onStep: (step, mode) => {
        if (mode === "app" && step === "cambiar y confirmar (B)") {
          throw Object.assign(new Error("fallo simulado"), { code: "ECONNRESET", errno: -54 });
        }
      },
    });

    expect(result.measurements[0]).toEqual({ ok: true, mode: "control", rounds: ["REPEATABLE READ"] });
    expect(result.measurements[1]).toEqual({
      ok: false,
      mode: "app",
      rounds: [],
      step: "cambiar y confirmar (B)",
      error: "Error (code ECONNRESET, errno -54)",
    });
    // Un modo que falla no impide medir los demás.
    expect(result.measurements[2]).toEqual({ ok: true, mode: "session", rounds: ["READ COMMITTED"] });
    expect(result.cleanupError).toBeNull();
    expect(await probeTables()).toEqual([]);
  });

  it("si falla al restaurar el nivel de la sesión, lo indica y no devuelve la conexión cambiada al pool", async () => {
    const result = await probeIsolation(testDb.db.$client, {
      rounds: 1,
      onStep: (step) => {
        if (step === "restaurar el nivel de la sesión") throw new Error("fallo simulado");
      },
    });
    expect(result.measurements[2]).toMatchObject({ ok: false, mode: "session", step: "restaurar el nivel de la sesión" });
    expect(await probeTables()).toEqual([]);

    const pool = testDb.db.$client.promise();
    const conns = await Promise.all([pool.getConnection(), pool.getConnection(), pool.getConnection()]);
    try {
      for (const conn of conns) {
        const [rows] = await conn.query("select @@session.transaction_isolation as level");
        expect(rows).toEqual([{ level: "REPEATABLE-READ" }]);
      }
    } finally {
      for (const conn of conns) conn.release();
    }
  });
});
