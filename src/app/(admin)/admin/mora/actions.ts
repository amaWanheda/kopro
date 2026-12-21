"use server";

import { WRITE_ROLES } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import {
  billingSettingsSchema,
  feeDaysCorrectionSchema,
  ibcCorrectionSchema,
  ibcRateSchema,
  lateRateCorrectionSchema,
} from "@/lib/validation/billing";
import { runProjectAction, runStaffAction } from "@/server/admin-action";
import {
  recordFeeDaysCorrection,
  recordIbcCorrection,
  recordIbcRate,
  recordLateRateCorrection,
  updateBillingSettings,
} from "@/server/billing-settings";

/** Tasa de mora, días y abono mínimo: del proyecto de la sesión, nunca del cliente. */
export async function updateBillingSettingsAction(renderedProjectId: unknown, input: unknown): Promise<ActionResult> {
  return runProjectAction("updateBillingSettings", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    await updateBillingSettings(db, session, billingSettingsSchema.parse(input));
    return null;
  });
}

/** IBC certificado del mes. Es nacional: no depende del proyecto activo. */
export async function recordIbcRateAction(input: unknown): Promise<ActionResult> {
  return runStaffAction("recordIbcRate", WRITE_ROLES, async ({ db, session }) => {
    await recordIbcRate(db, session, ibcRateSchema.parse(input));
    return null;
  });
}

/** Corrección hacia adelante de un IBC en uso. Es nacional. */
export async function recordIbcCorrectionAction(input: unknown): Promise<ActionResult> {
  return runStaffAction("recordIbcCorrection", WRITE_ROLES, async ({ db, session }) => {
    await recordIbcCorrection(db, session, ibcCorrectionSchema.parse(input));
    return null;
  });
}

/** Corrección hacia adelante de la tasa de mora en uso, del proyecto de la sesión. */
export async function recordLateRateCorrectionAction(renderedProjectId: unknown, input: unknown): Promise<ActionResult> {
  return runProjectAction("recordLateRateCorrection", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    await recordLateRateCorrection(db, session, lateRateCorrectionSchema.parse(input));
    return null;
  });
}

/** Corrección hacia adelante de los días de vencimiento y de gracia en uso. */
export async function recordFeeDaysCorrectionAction(renderedProjectId: unknown, input: unknown): Promise<ActionResult> {
  return runProjectAction("recordFeeDaysCorrection", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    await recordFeeDaysCorrection(db, session, feeDaysCorrectionSchema.parse(input));
    return null;
  });
}
