"use server";

import { WRITE_ROLES } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import { circularDraftFromForm, circularIdSchema, circularWithdrawSchema } from "@/lib/validation/circulars";
import { runProjectAction } from "@/server/admin-action";
import {
  createCircularDraft,
  deleteCircularDraft,
  publishCircular,
  removeCircularPdf,
  updateCircularDraft,
  withdrawCircular,
} from "@/server/circulars";
import { assertSectionAvailable } from "@/server/sections";

/**
 * Acciones de la administración sobre las circulares. Proyecto y usuario salen
 * de la sesión; solo superadmin y admin. El PDF se sube por su propia ruta
 * (`[id]/adjunto`), no por aquí: así no cambia el límite de 1 MB de las server
 * actions. Los textos nunca van a los logs (`safeErrorDetail`).
 */

export async function createCircularAction(renderedProjectId: unknown, data: FormData): Promise<ActionResult<{ id: string }>> {
  return runProjectAction("createCircular", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "circulares");
    return createCircularDraft(db, session, circularDraftFromForm(data));
  });
}

export async function updateCircularAction(renderedProjectId: unknown, circularId: unknown, data: FormData): Promise<ActionResult> {
  return runProjectAction("updateCircular", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "circulares");
    await updateCircularDraft(db, session, circularIdSchema.parse(circularId), circularDraftFromForm(data));
    return null;
  });
}

export async function deleteCircularAction(renderedProjectId: unknown, circularId: unknown): Promise<ActionResult> {
  return runProjectAction("deleteCircular", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "circulares");
    await deleteCircularDraft(db, session, circularIdSchema.parse(circularId));
    return null;
  });
}

export async function removeCircularPdfAction(renderedProjectId: unknown, circularId: unknown): Promise<ActionResult> {
  return runProjectAction("removeCircularPdf", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "circulares");
    await removeCircularPdf(db, session, circularIdSchema.parse(circularId));
    return null;
  });
}

/** Publica un borrador: recibe el número consecutivo del proyecto. */
export async function publishCircularAction(renderedProjectId: unknown, circularId: unknown): Promise<ActionResult<{ number: number }>> {
  return runProjectAction("publishCircular", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "circulares");
    return publishCircular(db, session, circularIdSchema.parse(circularId));
  });
}

/** Retira una publicada con un motivo obligatorio. */
export async function withdrawCircularAction(renderedProjectId: unknown, circularId: unknown, data: FormData): Promise<ActionResult> {
  return runProjectAction("withdrawCircular", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "circulares");
    const { reason } = circularWithdrawSchema.parse({ reason: data.get("reason") });
    await withdrawCircular(db, session, circularIdSchema.parse(circularId), reason);
    return null;
  });
}
