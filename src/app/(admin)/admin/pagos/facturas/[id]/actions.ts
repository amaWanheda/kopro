"use server";

import { WRITE_ROLES } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import { manualCreditNoteSchema } from "@/lib/validation/credit-notes";
import { runProjectAction } from "@/server/admin-action";
import { issueManualCreditNote } from "@/server/invoicing/credit-notes";
import { notifyCreditNoteRequested } from "@/server/jobs/inngest";

/**
 * Emite una nota crédito (rebaja) sobre una factura aceptada: solo superadmin y
 * admin, en el proyecto de la sesión (nunca el que llegue del cliente). Registra
 * el ajuste, el saldo a favor y la solicitud de la nota en una transacción; la
 * nota se crea, firma y envía en segundo plano.
 */
export async function issueCreditNoteAction(
  renderedProjectId: unknown,
  input: unknown,
): Promise<ActionResult<{ requestId: string; total: number }>> {
  return runProjectAction("issueCreditNote", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    const result = await issueManualCreditNote(db, session, manualCreditNoteSchema.parse(input));
    // Después de confirmar la rebaja: la nota en segundo plano. Si el aviso falla, la recoge el barrido.
    await notifyCreditNoteRequested({ projectId: session.projectId, requestId: result.requestId });
    return { requestId: result.requestId, total: result.total };
  });
}
