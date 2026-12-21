"use server";

import { STAFF_ROLES, WRITE_ROLES } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import {
  feeGenerationConfirmSchema,
  feeGenerationSchema,
  feeGroupSchema,
  feeMonthEditConfirmSchema,
  feeMonthEditSchema,
  feeYearSchema,
  fineSchema,
} from "@/lib/validation/fees";
import { runProjectAction, runProjectQuery } from "@/server/admin-action";
import {
  editFeeMonth,
  generateFees,
  listFeeGroupItems,
  listFeeMonths,
  previewFeeGeneration,
  previewFeeMonthEdit,
  recordFine,
  type FeeGenerationPreview,
  type FeeGenerationResult,
  type FeeGroupItem,
  type FeeMonth,
  type FeeMonthEditPreview,
} from "@/server/fees";

/** Vista previa del cambio de monto de un mes: monto anterior y nuevo, lotes y cuántos ya pagaron. */
export async function previewFeeMonthEditAction(
  renderedProjectId: unknown,
  input: unknown,
): Promise<ActionResult<FeeMonthEditPreview>> {
  return runProjectQuery("previewFeeMonthEdit", WRITE_ROLES, renderedProjectId, async ({ db, session }) =>
    previewFeeMonthEdit(db, session, feeMonthEditSchema.parse(input)),
  );
}

/** Cambia el monto de la ordinaria de un mes en curso o futuro: un ajuste por lote con la diferencia. */
export async function editFeeMonthAction(
  renderedProjectId: unknown,
  input: unknown,
): Promise<ActionResult<{ adjusted: number; totalDifference: number; credit: number }>> {
  return runProjectAction("editFeeMonth", WRITE_ROLES, renderedProjectId, async ({ db, session }) =>
    editFeeMonth(db, session, feeMonthEditConfirmSchema.parse(input)),
  );
}

/** Meses del año y cuántos lotes con residente aún no tienen la ordinaria de cada uno. */
export async function listFeeMonthsAction(
  renderedProjectId: unknown,
  year: unknown,
): Promise<ActionResult<{ lots: number; months: FeeMonth[] }>> {
  return runProjectQuery("listFeeMonths", WRITE_ROLES, renderedProjectId, async ({ db, session }) =>
    listFeeMonths(db, session, feeYearSchema.parse(year)),
  );
}

/** Vista previa de la generación, en el proyecto de la sesión (nunca el del cliente). */
export async function previewFeeGenerationAction(
  renderedProjectId: unknown,
  input: unknown,
): Promise<ActionResult<FeeGenerationPreview>> {
  return runProjectQuery("previewFeeGeneration", WRITE_ROLES, renderedProjectId, async ({ db, session }) =>
    previewFeeGeneration(db, session, feeGenerationSchema.parse(input)),
  );
}

/** Genera las cuotas confirmadas en la vista previa. */
export async function generateFeesAction(
  renderedProjectId: unknown,
  input: unknown,
): Promise<ActionResult<FeeGenerationResult>> {
  return runProjectAction("generateFees", WRITE_ROLES, renderedProjectId, async ({ db, session }) =>
    generateFees(db, session, feeGenerationConfirmSchema.parse(input)),
  );
}

/** Multa a un solo lote del proyecto de la sesión. */
export async function recordFineAction(renderedProjectId: unknown, input: unknown): Promise<ActionResult<{ id: string }>> {
  return runProjectAction("recordFine", WRITE_ROLES, renderedProjectId, async ({ db, session }) =>
    recordFine(db, session, fineSchema.parse(input)),
  );
}

/** Cuotas de un grupo de la tabla (mes, tipo y valor), al desplegarlo. Todos los roles del panel. */
export async function listFeeGroupItemsAction(
  renderedProjectId: unknown,
  input: unknown,
): Promise<ActionResult<FeeGroupItem[]>> {
  return runProjectQuery("listFeeGroupItems", STAFF_ROLES, renderedProjectId, async ({ db, session }) =>
    listFeeGroupItems(db, session, feeGroupSchema.parse(input)),
  );
}
