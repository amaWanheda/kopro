import "server-only";

import { paymentAlerts } from "@/db/schema";

import { recordSystemAudit } from "../audit";
import type { Db } from "../auth/types";
import { safeErrorDetail, uniqueViolation } from "../errors";
import { inTransaction } from "../transaction";

import type { InvoicingError } from "./errors";

/** De qué es la alerta: una factura ya creada o la solicitud de factura de un pago. */
export type InvoiceFailureSubject = { projectId: string; lotId: string; label: string } & (
  | { invoiceId: string }
  | { requestId: string; paymentId: string }
);

/**
 * Alerta `invoice_failed` para la administración: la factura de un pago no se
 * pudo crear, firmar o enviar. Una sola abierta por factura (o solicitud) y motivo. Va en su propia
 * transacción, después de deshacer la de la factura, y nunca hace fallar al
 * llamador ni toca pagos. El motivo es el mensaje del error, sin datos personales.
 */
export async function alertInvoiceFailure(
  db: Db,
  invoice: InvoiceFailureSubject,
  error: InvoicingError,
): Promise<void> {
  const reason = `Factura ${invoice.label}: ${error.message}`.slice(0, 1000);
  const subject = "invoiceId" in invoice ? `invoice:${invoice.invoiceId}` : `invoice-request:${invoice.requestId}`;
  const paymentId = "paymentId" in invoice ? invoice.paymentId : null;
  try {
    await inTransaction(db, async (tx) => {
      const alert = { id: crypto.randomUUID() };
      try {
        await tx.insert(paymentAlerts).values({
          ...alert,
          projectId: invoice.projectId,
          lotId: invoice.lotId,
          kind: "invoice_failed",
          paymentId,
          reason,
          dedupeKey: `${invoice.projectId}:${subject}:${error.code}`,
        });
      } catch (insertError) {
        // Ya hay una abierta para esa factura y ese motivo: no se repite.
        if (uniqueViolation(insertError) === "payment_alerts_open_dedupe_unique") return;
        throw insertError;
      }
      await recordSystemAudit(tx, {
        projectId: invoice.projectId,
        action: "payment_alert.invoice_failed",
        entityType: "payment_alert",
        entityId: alert.id,
        after: { lotId: invoice.lotId, subject, paymentId, code: error.code },
      });
    });
  } catch (alertError) {
    // La alerta es un aviso: si falla, se registra sin datos personales y sigue el error original.
    console.error(`[facturación] no se pudo crear la alerta de factura fallida: ${safeErrorDetail(alertError)}`);
  }
}
