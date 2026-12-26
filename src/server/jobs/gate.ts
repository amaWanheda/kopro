import "server-only";

import type { GatePurgeResult } from "../gate";

import type { JobStep } from "./invoicing";

/**
 * Tarea diaria de Portería (4:30 de Bogotá): borra el nombre, la placa y los
 * textos libres de lo cerrado hace más del plazo de la sección
 * (`GATE_RETENTION_DAYS`). La lógica está en `purgeGateData`; `functions.ts` la registra.
 */

export type GateJobDeps = {
  /** La sección «Portería» está abierta (`isSectionOpen`). */
  isOpen(): boolean;
  purge(now: Date): Promise<GatePurgeResult>;
};

export type GateSweepResult = { status: "section_closed" } | ({ status: "done" } & GatePurgeResult);

/** Con la sección bloqueada termina sin leer ni escribir datos. */
export async function sweepGateData(step: JobStep, deps: GateJobDeps): Promise<GateSweepResult> {
  if (!deps.isOpen()) return { status: "section_closed" };
  const result = await step.run("purge-gate-data", () => deps.purge(new Date()));
  return { status: "done", ...result };
}
