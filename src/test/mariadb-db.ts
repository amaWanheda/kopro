/**
 * Base MariaDB de pruebas sin depender de Vitest: la usan las unitarias (vía
 * `@/test/mariadb`) y el backend de las e2e, que corre con tsx.
 */
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import type { Pool } from "mysql2/promise";

import { createMariaDbPool } from "@/db/connection";
import * as schema from "@/db/schema";

/** Las migraciones reales del repositorio. */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));

/**
 * Base de pruebas (`docker compose up -d`). Su usuario puede crear y borrar las
 * bases `kopro_test*`: cada archivo de prueba usa una propia, así que corren en
 * paralelo sin verse.
 */
const DEFAULT_TEST_DATABASE_URL = "mysql://kopro:kopro_dev@127.0.0.1:3306/kopro_test";

function testDatabaseUrl(): URL {
  return new URL(process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL);
}

/** SQL crudo contra la base de la prueba. */
export type TestSql = {
  /** Una o varias sentencias separadas por `;`. */
  exec(statements: string): Promise<void>;
  /** Una consulta; devuelve las filas tal como las entrega el driver. */
  query<T>(statement: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /**
   * Para forzar carreras: ejecuta `statement` (p. ej. un `select … for update`) en una transacción
   * abierta en su propia conexión y la deja abierta. `waitForWaiters(n)` espera a que haya `n`
   * consultas en curso en esta base (bloqueadas detrás); `release()` confirma y suelta la conexión.
   */
  hold(statement: string): Promise<{ waitForWaiters(n: number): Promise<void>; release(): Promise<void> }>;
};

/** Cuánto esperar a que las operaciones de una carrera queden bloqueadas. */
const WAITERS_TIMEOUT_MS = 10_000;

function testSql(pool: Pool): TestSql {
  return {
    async exec(statements) {
      await pool.query(statements);
    },
    async query<T>(statement: string, params: unknown[] = []) {
      const [rows] = await pool.query(statement, params);
      return { rows: rows as T[] };
    },
    async hold(statement) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        await connection.query(statement);
      } catch (error) {
        connection.release();
        throw error;
      }
      return {
        async waitForWaiters(n) {
          const deadline = Date.now() + WAITERS_TIMEOUT_MS;
          for (;;) {
            // Sin el privilegio PROCESS, `processlist` muestra solo las conexiones del mismo usuario: las de la prueba.
            const [rows] = await pool.query(
              `select count(*) as n from information_schema.processlist
               where db = database() and command = 'Query' and id <> connection_id()`,
            );
            const [row] = rows as { n: number }[];
            if (Number(row?.n) >= n) return;
            if (Date.now() > deadline) throw new Error(`hold: no hubo ${n} consultas bloqueadas a tiempo.`);
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
        },
        async release() {
          try {
            await connection.commit();
          } finally {
            connection.release();
          }
        },
      };
    },
  };
}

/**
 * Crea una base vacía, le aplica las migraciones reales y devuelve Drizzle (como
 * en la app: sin LATERAL) y SQL crudo. `dispose` borra la base: llámalo en `afterAll`.
 * Con `suffix` el nombre es fijo (`kopro_test_<suffix>`) y una base anterior con ese
 * nombre se borra antes: así otro proceso (la app de e2e) sabe a cuál conectarse.
 */
export async function createTestDb({
  suffix,
  migrationsFolder = MIGRATIONS_FOLDER,
}: {
  suffix?: string;
  /** Otra carpeta de migraciones, p. ej. solo las primeras, para probar una migración de datos. */
  migrationsFolder?: string;
} = {}) {
  const adminUrl = testDatabaseUrl();
  const name = `${adminUrl.pathname.slice(1)}_${suffix ?? randomBytes(4).toString("hex")}`;

  const admin = createMariaDbPool(adminUrl.toString(), { connectionLimit: 1 }).promise();
  if (suffix) await admin.query(`drop database if exists \`${name}\``);
  await admin.query(`create database \`${name}\` character set utf8mb4 collate utf8mb4_unicode_ci`);

  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const pool = createMariaDbPool(url.toString(), { connectionLimit: 6, multipleStatements: true });
  const db = drizzle({ client: pool, schema, mode: "planetscale" });

  const dispose = async () => {
    await pool.promise().end();
    await admin.query(`drop database if exists \`${name}\``);
    await admin.end();
  };

  try {
    await migrate(db, { migrationsFolder });
  } catch (error) {
    await dispose();
    throw error;
  }

  const sql = testSql(pool.promise());
  const { rows: tables } = await sql.query<{ name: string }>(
    `select table_name as name from information_schema.tables
     where table_schema = ? and table_type = 'BASE TABLE' and table_name <> '__drizzle_migrations'`,
    [name],
  );

  /**
   * Vacía todas las tablas (no las migraciones). Crear la base cuesta segundos:
   * se crea una vez por archivo (`beforeAll`) y se vacía antes de cada prueba.
   * `truncate` no dispara los triggers de inmutabilidad, que siguen activos.
   */
  const reset = async () => {
    await sql.exec(
      [
        "set foreign_key_checks = 0",
        ...tables.map((t) => `truncate table \`${t.name}\``),
        "set foreign_key_checks = 1",
      ].join(";\n"),
    );
  };

  return { db, sql, name, reset, dispose };
}

export type TestDb = Awaited<ReturnType<typeof createTestDb>>;
