import { afterAll, beforeAll, inject } from "vitest";

import { createTestDb, RUN_DB_PREFIX, type TestDb } from "./mariadb-db";

export { createTestDb, MIGRATIONS_FOLDER, type TestDb, type TestSql } from "./mariadb-db";

/**
 * La primera vez en cada proceso, la base se crea y se migra: con varios procesos a la
 * vez el DDL de MariaDB va casi en serie: medido en local (diciembre de 2026), ≈23 s una
 * base sola, ≈68 s con 3 a la vez y ≈131 s con 6. Por eso Vitest corre con 3 procesos
 * (`maxWorkers` en `vitest.config.ts`) y este límite no se sube.
 */
const CREATE_TIMEOUT_MS = 120_000;

/**
 * La base del proceso de Vitest en esta corrida. Los archivos de un mismo proceso corren
 * uno tras otro, así que la comparten sin verse: cada uno la vacía con `fresh()`. Migrar
 * una base por archivo (69) era lo que saturaba la base local y hacía agotar los tiempos.
 */
function workerDbSuffix(): string {
  const poolId = process.env.VITEST_POOL_ID;
  if (!poolId) throw new Error("sharedTestDb: falta VITEST_POOL_ID (¿se corre fuera de Vitest?).");
  return `${RUN_DB_PREFIX}${inject("testRunId")}_w${poolId}`;
}

/**
 * Una base para el archivo de prueba: la del proceso, ya migrada (la toma en
 * `beforeAll` y suelta sus conexiones en `afterAll`; la borra el `globalSetup` al
 * terminar la corrida). `fresh()` la devuelve vacía (llámalo en `beforeEach`), como si
 * fuera nueva, sin pagar las migraciones en cada prueba.
 */
export function sharedTestDb(): { fresh(): Promise<TestDb> } {
  let testDb: TestDb | undefined;
  beforeAll(async () => {
    testDb = await createTestDb({ suffix: workerDbSuffix(), keep: true });
  }, CREATE_TIMEOUT_MS);
  afterAll(async () => {
    await testDb?.dispose();
  });
  return {
    async fresh() {
      if (!testDb) throw new Error("sharedTestDb: la base aún no existe (llama a fresh() en beforeEach o en una prueba).");
      await testDb.reset();
      return testDb;
    },
  };
}
