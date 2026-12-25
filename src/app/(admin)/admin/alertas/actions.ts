"use server";

import { WRITE_ROLES } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import { runProjectAction, runStaffAction } from "@/server/admin-action";
import { UserError } from "@/server/errors";
import { reviewIbcNotice } from "@/server/ibc-notices";
import { reviewPaymentAlert } from "@/server/payments/alerts";
import { notifyPaymentApproved } from "@/server/jobs/inngest";
import { reprocessUnappliedPayment } from "@/server/payments/reprocess";
import { getTransaction } from "@/server/payments/wompi/client";
import { getWompiEnv } from "@/server/payments/wompi/env";

/** Marca una alerta de pagos como revisada. Solo superadmin y admin, en el proyecto de la sesión. */
export async function reviewPaymentAlertAction(renderedProjectId: unknown, input: unknown): Promise<ActionResult> {
  return runProjectAction("reviewPaymentAlert", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    await reviewPaymentAlert(db, session, input);
    return null;
  });
}

/** Marca un aviso del IBC como revisado. Es nacional: no depende del proyecto activo. */
export async function reviewIbcNoticeAction(input: unknown): Promise<ActionResult> {
  return runStaffAction("reviewIbcNotice", WRITE_ROLES, async ({ db, session }) => {
    await reviewIbcNotice(db, session, input);
    return null;
  });
}

const STATUS_TEXT: Partial<Record<string, string>> = { pending: "pendiente", declined: "rechazada", voided: "anulada", error: "con error", approved: "aprobada" };

/**
 * Reprocesa un pago aprobado pendiente de aplicar: consulta Wompi y lo aplica
 * como el webhook. Solo superadmin y admin, en el proyecto de la sesión.
 * Devuelve el mensaje que ve la administración.
 */
export async function reprocessPaymentAlertAction(renderedProjectId: unknown, input: unknown): Promise<ActionResult<string>> {
  return runProjectAction("reprocessPaymentAlert", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    let config: ReturnType<typeof getWompiEnv>;
    try {
      config = getWompiEnv();
    } catch {
      throw new UserError("Wompi no está configurado. Revisa las variables de entorno.");
    }
    const result = await reprocessUnappliedPayment(db, session, input, {
      getTransaction: (id) => getTransaction({ config }, id),
      onPaymentApproved: notifyPaymentApproved,
    });
    switch (result.status) {
      case "applied":
        return `Pago aplicado. Comprobante n.º ${result.receiptNumber}.`;
      case "already_applied":
        return "Este pago ya estaba aplicado.";
      case "not_approved":
        return `Wompi informa la transacción ${STATUS_TEXT[result.transactionStatus] ?? result.transactionStatus}: no se aplicó.`;
    }
  });
}
