import { randomBytes } from "node:crypto";

import type { TestProject } from "vitest/node";

import { dropRunTestDbs } from "./mariadb-db";

declare module "vitest" {
  export interface ProvidedContext {
    /** Identifica la corrida: `<inicio en ms>_<azar>`. Nombra sus bases de prueba. */
    testRunId: string;
  }
}

/** Una corrida interrumpida no borra sus bases: se borran en la siguiente. */
const STALE_RUN_MS = 6 * 60 * 60 * 1000;

/** Cada proceso de Vitest reutiliza una base migrada; al terminar la corrida se borran. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const runId = `${Date.now()}_${randomBytes(3).toString("hex")}`;
  project.provide("testRunId", runId);
  await dropRunTestDbs({ olderThanMs: STALE_RUN_MS });
  return async () => {
    await dropRunTestDbs({ runId });
  };
}
