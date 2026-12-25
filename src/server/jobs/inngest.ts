import "server-only";

import { eventType, Inngest } from "inngest";
import { z } from "zod";

import { safeErrorDetail } from "../errors";

import { getJobsConfig } from "./env";

/**
 * Cliente de Inngest (tareas en segundo plano con reintentos). Se crea al
 * primer uso con la configuración de `env.ts`: en desarrollo, contra el Inngest
 * Dev Server; en producción, contra Inngest Cloud con sus llaves.
 *
 * Los eventos llevan solo ids: nunca cédulas, XML ni secretos (Ley 1581).
 */

export const INNGEST_APP_ID = "kopro";

/** Pago aprobado y ya confirmado en la base: hay que facturarlo. */
export const paymentApprovedEvent = eventType("invoicing/payment.approved", {
  schema: z.object({ projectId: z.uuid(), paymentId: z.uuid() }),
});

export type PaymentApprovedData = { projectId: string; paymentId: string };

let client: Inngest | null = null;

/** El cliente, o null si la automatización está desactivada en este entorno. */
export function getInngest(): Inngest | null {
  const config = getJobsConfig();
  if (!config.enabled) return null;
  client ??=
    config.mode === "dev"
      ? new Inngest({ id: INNGEST_APP_ID, isDev: true })
      : new Inngest({ id: INNGEST_APP_ID, isDev: false, eventKey: config.eventKey, signingKey: config.signingKey });
  return client;
}

/**
 * Avisa a Inngest de un pago aprobado. Se llama DESPUÉS de confirmar la
 * transacción del pago y nunca lanza: si la automatización está desactivada no
 * hace nada, y si el envío falla solo lo registra (sin datos personales); el
 * barrido de cada hora recoge la solicitud pendiente. El id del evento es el
 * del pago: Inngest descarta un segundo envío del mismo pago.
 */
export async function notifyPaymentApproved(data: PaymentApprovedData): Promise<void> {
  try {
    const inngest = getInngest();
    if (!inngest) return;
    await inngest.send(paymentApprovedEvent.create(data, { id: `invoice-payment-${data.paymentId}` }));
  } catch (error) {
    console.error(`[tareas] no se pudo enviar el evento del pago ${data.paymentId}; lo recogerá el barrido: ${safeErrorDetail(error)}`);
  }
}

/**
 * Solicitud de factura ya confirmada en la base que no sale de un pago (la
 * aplicación de un saldo a favor de rebaja): hay que crear, firmar y enviar la factura.
 */
export const invoiceRequestedEvent = eventType("invoicing/invoice.requested", {
  schema: z.object({ projectId: z.uuid(), requestId: z.uuid() }),
});

export type InvoiceRequestedData = { projectId: string; requestId: string };

/**
 * Avisa a Inngest de una solicitud de factura, DESPUÉS de confirmarla. Nunca
 * lanza: si falla, la recoge el barrido. El id del evento es el de la solicitud.
 */
export async function notifyInvoiceRequested(data: InvoiceRequestedData): Promise<void> {
  try {
    const inngest = getInngest();
    if (!inngest) return;
    await inngest.send(invoiceRequestedEvent.create(data, { id: `invoice-request-${data.requestId}` }));
  } catch (error) {
    console.error(`[tareas] no se pudo enviar el evento de la solicitud de factura ${data.requestId}; lo recogerá el barrido: ${safeErrorDetail(error)}`);
  }
}

/** Solicitud de nota crédito ya confirmada en la base: hay que crear, firmar y enviar la nota. */
export const creditNoteRequestedEvent = eventType("invoicing/credit-note.requested", {
  schema: z.object({ projectId: z.uuid(), requestId: z.uuid() }),
});

export type CreditNoteRequestedData = { projectId: string; requestId: string };

/**
 * Avisa a Inngest de una solicitud de nota crédito, DESPUÉS de confirmarla.
 * Nunca lanza (el barrido recoge la solicitud). `eventId`: por defecto, el de la
 * solicitud; al volver a intentar una que esperaba la aceptación de una factura
 * se usa otro (Inngest descarta un id repetido).
 */
export async function notifyCreditNoteRequested(data: CreditNoteRequestedData, eventId = `credit-note-${data.requestId}`): Promise<void> {
  try {
    const inngest = getInngest();
    if (!inngest) return;
    await inngest.send(creditNoteRequestedEvent.create(data, { id: eventId }));
  } catch (error) {
    console.error(`[tareas] no se pudo enviar el evento de la nota crédito ${data.requestId}; lo recogerá el barrido: ${safeErrorDetail(error)}`);
  }
}
