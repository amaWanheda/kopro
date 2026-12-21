"use server";

import { WRITE_ROLES } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import { manualAdjustmentSchema } from "@/lib/validation/adjustments";
import { runProjectAction, runProjectQuery } from "@/server/admin-action";
import {
  type AdjustmentPreview,
  type AdjustmentResult,
  previewManualAdjustment,
  recordManualAdjustment,
} from "@/server/adjustments";

/** Vista previa del ajuste: capital nuevo y saldo a favor que generaría. No registra nada. */
export async function previewAdjustmentAction(
  renderedProjectId: unknown,
  input: unknown,
): Promise<ActionResult<AdjustmentPreview>> {
  return runProjectQuery("previewAdjustment", WRITE_ROLES, renderedProjectId, async ({ db, session }) =>
    previewManualAdjustment(db, session, manualAdjustmentSchema.parse(input)),
  );
}

/**
 * Ajuste manual a una cuota, ya confirmado con su vista previa (`expectedCredit`).
 * El proyecto sale de la sesión; la cuota y el lote se validan contra él.
 */
export async function recordAdjustmentAction(
  renderedProjectId: unknown,
  input: unknown,
): Promise<ActionResult<AdjustmentResult>> {
  return runProjectAction("recordAdjustment", WRITE_ROLES, renderedProjectId, async ({ db, session }) =>
    recordManualAdjustment(db, session, manualAdjustmentSchema.parse(input)),
  );
}
