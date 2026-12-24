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
  keep = false,
}: {
  suffix?: string;
  /** Otra carpeta de migraciones, p. ej. solo las primeras, para probar una migración de datos. */
  migrationsFolder?: string;
  /**
   * Con `suffix`: si la base ya existe se reutiliza (solo se aplican las migraciones que
   * falten) y `dispose` no la borra. Migrar una base cuesta segundos de DDL y la base local
   * los hace casi en serie: así cada proceso de Vitest migra la suya una sola vez.
   */
  keep?: boolean;
} = {}) {
  const adminUrl = testDatabaseUrl();
  const name = `${adminUrl.pathname.slice(1)}_${suffix ?? randomBytes(4).toString("hex")}`;

  const admin = createMariaDbPool(adminUrl.toString(), { connectionLimit: 1 }).promise();
  if (suffix && !keep) await admin.query(`drop database if exists \`${name}\``);
  await admin.query(`create database if not exists \`${name}\` character set utf8mb4 collate utf8mb4_unicode_ci`);

  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const pool = createMariaDbPool(url.toString(), { connectionLimit: 6, multipleStatements: true });
  const db = drizzle({ client: pool, schema, mode: "planetscale" });

  const drop = async () => {
    await pool.promise().end();
    await admin.query(`drop database if exists \`${name}\``);
    await admin.end();
  };
  const dispose = keep
    ? async () => {
        await pool.promise().end();
        await admin.end();
      }
    : drop;

  try {
    await migrate(db, { migrationsFolder });
  } catch (error) {
    // Una base reutilizada a medio migrar no se arregla sola: se borra.
    await drop();
    throw error;
  }

  const sql = testSql(pool.promise());
  const { rows: tables } = await sql.query<{ name: string }>(
    `select table_name as name from information_schema.tables
     where table_schema = ? and table_type = 'BASE TABLE' and table_name <> '__drizzle_migrations'`,
    [name],
  );

  // Tablas inmutables (con trigger que impide `delete`): solo se vacían con `truncate`.
  const { rows: guarded } = await sql.query<{ name: string }>(
    `select distinct event_object_table as name from information_schema.triggers
     where trigger_schema = ? and event_manipulation = 'DELETE'`,
    [name],
  );
  const immutable = new Set(guarded.map((t) => t.name));
  const hasRows = tables.map((t) => `(select '${t.name}' as name from \`${t.name}\` limit 1)`).join(" union all ");

  /**
   * Vacía las tablas con filas (no las migraciones). Crear la base cuesta segundos:
   * se crea una vez por archivo (`beforeAll`) y se vacía antes de cada prueba.
   * Solo las que tienen filas: `truncate` rehace el archivo de la tabla en disco y,
   * con las 33 tablas en cada prueba y varios archivos en paralelo, saturaba la base
   * local (pruebas de ~3 s que a veces agotaban el tiempo). Las inmutables se vacían
   * con `truncate`, que no dispara sus triggers (siguen activos); el resto, con `delete`.
   */
  const reset = async () => {
    if (tables.length === 0) return;
    const { rows: dirty } = await sql.query<{ name: string }>(hasRows);
    if (dirty.length === 0) return;
    await sql.exec(
      [
        "set foreign_key_checks = 0",
        ...dirty.map((t) => (immutable.has(t.name) ? `truncate table \`${t.name}\`` : `delete from \`${t.name}\``)),
        "set foreign_key_checks = 1",
      ].join(";\n"),
    );
  };

  return { db, sql, name, reset, dispose };
}

export type TestDb = Awaited<ReturnType<typeof createTestDb>>;

/** Prefijo de las bases que reutiliza una corrida de Vitest (una por proceso). */
export const RUN_DB_PREFIX = "run";

/**
 * Borra las bases de las corridas de Vitest: las de `runId` o, sin él, las de corridas
 * que empezaron hace más de `olderThanMs` (interrumpidas antes de borrar las suyas).
 */
export async function dropRunTestDbs({ runId, olderThanMs }: { runId?: string; olderThanMs?: number }): Promise<void> {
  const adminUrl = testDatabaseUrl();
  const base = adminUrl.pathname.slice(1);
  const admin = createMariaDbPool(adminUrl.toString(), { connectionLimit: 1 }).promise();
  try {
    const [rows] = await admin.query(`select schema_name as name from information_schema.schemata where schema_name like ?`, [
      `${base}\\_${RUN_DB_PREFIX}%`,
    ]);
    const pattern = new RegExp(`^${base}_${RUN_DB_PREFIX}([0-9]+)_[0-9a-z]+_w[0-9]+$`);
    for (const { name } of rows as { name: string }[]) {
      const match = pattern.exec(name);
      if (!match) continue;
      const startedAt = Number(match[1]);
      const own = runId !== undefined && name.startsWith(`${base}_${RUN_DB_PREFIX}${runId}_`);
      const stale = olderThanMs !== undefined && Date.now() - startedAt > olderThanMs;
      if (own || stale) await admin.query(`drop database if exists \`${name}\``);
    }
  } finally {
    await admin.end();
  }
}
