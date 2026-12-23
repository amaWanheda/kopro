import { afterAll, beforeAll } from "vitest";

import { createTestDb, type TestDb } from "./mariadb-db";

export { createTestDb, MIGRATIONS_FOLDER, type TestDb, type TestSql } from "./mariadb-db";

/** Crear la base aplica todas las migraciones: con varios archivos en paralelo tarda. */
const CREATE_TIMEOUT_MS = 120_000;

/**
 * Una base por archivo de prueba: la crea en `beforeAll` y la borra en
 * `afterAll`. `fresh()` la devuelve vacía (llámalo en `beforeEach`), como si
 * fuera nueva, sin pagar las migraciones en cada prueba.
 */
export function sharedTestDb(): { fresh(): Promise<TestDb> } {
  let testDb: TestDb | undefined;
  beforeAll(async () => {
    testDb = await createTestDb();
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
