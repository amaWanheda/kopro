import "server-only";

import { eq } from "drizzle-orm";

import { paymentAlerts } from "@/db/schema";

import { recordSystemAudit } from "../audit";
import type { Db } from "../auth/types";
import { safeErrorDetail, uniqueViolation } from "../errors";
import { inTransaction } from "../transaction";

import type { InvoicingError } from "./errors";

/**
 * De qué es la alerta: una factura ya creada, la solicitud de factura de un pago
 * (o de una aplicación de saldo a favor: sin pago),
 * una nota crédito ya creada o la solicitud de nota crédito.
 */
export type InvoiceFailureSubject = { projectId: string; lotId: string; label: string } & (
  | { invoiceId: string }
  | { requestId: string; paymentId: string | null }
  | { creditNoteId: string }
  | { creditNoteRequestId: string; paymentId: string }
);

function subjectKey(subject: InvoiceFailureSubject): { key: string; document: string } {
  if ("invoiceId" in subject) return { key: `invoice:${subject.invoiceId}`, document: "Factura" };
  if ("requestId" in subject) return { key: `invoice-request:${subject.requestId}`, document: "Factura" };
  if ("creditNoteId" in subject) return { key: `credit-note:${subject.creditNoteId}`, document: "Nota crédito" };
  return { key: `credit-note-request:${subject.creditNoteRequestId}`, document: "Nota crédito" };
}

/**
 * Alerta `invoice_failed` para la administración: la factura de un pago (o una
 * nota crédito) no se pudo crear, firmar o enviar, o la DIAN la rechazó. Una sola abierta por factura (o solicitud) y motivo. Va en su propia
 * transacción, después de deshacer la de la factura, y nunca hace fallar al
 * llamador ni toca pagos. El motivo es el mensaje del error, sin datos personales.
 */
export async function alertInvoiceFailure(
  db: Db,
  invoice: InvoiceFailureSubject,
  error: InvoicingError,
): Promise<void> {
  const { key: subject, document } = subjectKey(invoice);
  const reason = `${document} ${invoice.label}: ${error.message}`.slice(0, 1000);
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

/**
 * Alerta `dian_stale`: una factura o nota crédito lleva más de 24 horas sin que la
 * DIAN la acepte ni la rechace. Una sola por documento, aunque se haya revisado:
 * la clave no se repite. Nunca lanza.
 */
export async function alertStaleDocument(
  db: Db,
  document: { projectId: string; lotId: string; kind: "invoice" | "credit_note"; id: string; label: string; paymentId: string | null },
): Promise<boolean> {
  const dedupeKey = staleDedupeKey(document);
  try {
    return await inTransaction(db, async (tx) => {
      const [existing] = await tx
        .select({ id: paymentAlerts.id })
        .from(paymentAlerts)
        .where(eq(paymentAlerts.dedupeKey, dedupeKey))
        .limit(1);
      if (existing) return false;
      const alert = { id: crypto.randomUUID() };
      const what = document.kind === "invoice" ? "La factura" : "La nota crédito";
      try {
        await tx.insert(paymentAlerts).values({
          ...alert,
          projectId: document.projectId,
          lotId: document.lotId,
          kind: "dian_stale",
          paymentId: document.paymentId,
          reason: `${what} ${document.label} lleva más de 24 horas sin que la DIAN la acepte ni la rechace.`,
          dedupeKey,
        });
      } catch (insertError) {
        if (uniqueViolation(insertError) === "payment_alerts_open_dedupe_unique") return false;
        throw insertError;
      }
      await recordSystemAudit(tx, {
        projectId: document.projectId,
        action: "payment_alert.dian_stale",
        entityType: "payment_alert",
        entityId: alert.id,
        after: { lotId: document.lotId, document: document.kind, documentId: document.id },
      });
      return true;
    });
  } catch (alertError) {
    console.error(`[facturación] no se pudo crear la alerta de documento sin respuesta: ${safeErrorDetail(alertError)}`);
    return false;
  }
}

export const staleDedupeKey = (document: { projectId: string; kind: "invoice" | "credit_note"; id: string }) =>
  `${document.projectId}:dian-stale:${document.kind}:${document.id}`;
