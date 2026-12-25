"use server";

import { WRITE_ROLES } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import {
  creditApplicationPreviewSchema,
  creditApplicationSchema,
  creditCancellationSchema,
  creditRefundSchema,
} from "@/lib/validation/lot-credits";
import { runProjectAction, runProjectQuery } from "@/server/admin-action";
import {
  applyLotCredit,
  cancelCreditMovement,
  type CreditApplicationPreview,
  type CreditDecisionResult,
  previewCreditApplication,
  recordCreditRefund,
} from "@/server/lot-credits";
import { notifyCreditNoteRequested, notifyInvoiceRequested } from "@/server/jobs/inngest";

/** Vista previa de aplicar un saldo a favor: cuánto baja cada cuota. No registra nada. */
export async function previewCreditApplicationAction(
  renderedProjectId: unknown,
  input: unknown,
): Promise<ActionResult<CreditApplicationPreview>> {
  return runProjectQuery("previewCreditApplication", WRITE_ROLES, renderedProjectId, async ({ db, session }) =>
    previewCreditApplication(db, session, creditApplicationPreviewSchema.parse(input)),
  );
}

/**
 * Aplica un saldo a favor a las cuotas, ya confirmado con su vista previa
 * (`expected`). Si el saldo es de una rebaja, después de confirmar avisa a
 * Inngest para facturar lo aplicado (si el aviso falla, lo recoge el barrido).
 */
export async function applyCreditAction(
  renderedProjectId: unknown,
  input: unknown,
): Promise<ActionResult<CreditApplicationPreview & { movementId: string }>> {
  return runProjectAction("applyCredit", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    const { invoiceRequestId, ...result } = await applyLotCredit(db, session, creditApplicationSchema.parse(input));
    if (invoiceRequestId) await notifyInvoiceRequested({ projectId: session.projectId, requestId: invoiceRequestId });
    return result;
  });
}

/** Registra una devolución de saldo a favor hecha por fuera de Kopro. */
export async function refundCreditAction(renderedProjectId: unknown, input: unknown): Promise<ActionResult<CreditDecisionResult>> {
  return runProjectAction("refundCredit", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    const { creditNoteRequestId, ...result } = await recordCreditRefund(db, session, creditRefundSchema.parse(input));
    // Después de confirmar la devolución: su nota crédito (Inngest). Nunca afecta a la devolución.
    if (creditNoteRequestId) await notifyCreditNoteRequested({ projectId: session.projectId, requestId: creditNoteRequestId });
    return result;
  });
}

/** Anula una aplicación o una devolución de saldo a favor, con motivo. */
export async function cancelCreditMovementAction(
  renderedProjectId: unknown,
  input: unknown,
): Promise<ActionResult<CreditDecisionResult>> {
  return runProjectAction("cancelCreditMovement", WRITE_ROLES, renderedProjectId, async ({ db, session }) =>
    cancelCreditMovement(db, session, creditCancellationSchema.parse(input)),
  );
}
