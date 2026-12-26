"use server";

import { WRITE_ROLES } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import { pqrIdSchema, pqrMessageSchema, pqrSettingsSchema } from "@/lib/validation/pqr";
import { runProjectAction } from "@/server/admin-action";
import { addPqrNote, answerPqr, closePqr, savePqrSettings, startPqr } from "@/server/pqr";
import { assertSectionAvailable } from "@/server/sections";

/**
 * Acciones de la administración sobre las PQR. Proyecto y usuario salen de la
 * sesión; solo superadmin y admin. Los textos nunca van a los logs: los errores
 * se registran con `safeErrorDetail` (sin valores).
 */

/** Plazo de respuesta (1 a 60 días). Solo afecta a las PQR nuevas. */
export async function savePqrSettingsAction(renderedProjectId: unknown, data: FormData): Promise<ActionResult> {
  return runProjectAction("savePqrSettings", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "pqr");
    const { responseDays } = pqrSettingsSchema.parse({ responseDays: data.get("responseDays") });
    await savePqrSettings(db, session, responseDays);
    return null;
  });
}

/** Pasa la PQR a «En trámite». */
export async function startPqrAction(renderedProjectId: unknown, requestId: unknown): Promise<ActionResult> {
  return runProjectAction("startPqr", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "pqr");
    await startPqr(db, session, pqrIdSchema.parse(requestId));
    return null;
  });
}

/** Respuesta que ve el residente en el portal, o nota interna que nunca ve. */
export async function postPqrMessageAction(
  renderedProjectId: unknown,
  requestId: unknown,
  kind: unknown,
  data: FormData,
): Promise<ActionResult> {
  return runProjectAction("postPqrMessage", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "pqr");
    const id = pqrIdSchema.parse(requestId);
    const { body } = pqrMessageSchema.parse({ body: data.get("body") });
    if (kind === "answer") await answerPqr(db, session, id, body);
    else if (kind === "note") await addPqrNote(db, session, id, body);
    else throw new Error("Tipo de mensaje inválido.");
    return null;
  });
}

/** Cierra la PQR (solo con al menos una respuesta). No se reabre. */
export async function closePqrAction(renderedProjectId: unknown, requestId: unknown): Promise<ActionResult> {
  return runProjectAction("closePqr", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "pqr");
    await closePqr(db, session, pqrIdSchema.parse(requestId));
    return null;
  });
}
