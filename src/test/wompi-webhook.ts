import { createHash } from "node:crypto";

import type { WompiTransaction } from "@/server/payments/wompi/client";

import { NOW } from "./payments-fixture";

/** Secreto de eventos de las pruebas. */
export const EVENTS_SECRET = "test_events_unit";
/** 10:10 a. m. del 18/12/2026 en Bogotá. */
export const PAID_AT = new Date("2026-12-18T15:10:00.000Z");

/** Transacción como la devuelve la API de Wompi (aprobada por defecto). */
export const wompiTransaction = (
  over: Partial<WompiTransaction> & { id: string; reference: string; amountInCents: number },
): WompiTransaction => ({
  status: "approved",
  statusMessage: null,
  currency: "COP",
  paymentMethodType: "PSE",
  createdAt: NOW,
  finalizedAt: PAID_AT,
  ...over,
});

/** Evento `transaction.updated` firmado como lo documenta Wompi. */
export function signedWompiEvent(
  tx: { id: string; reference: string; status: string; amountInCents: number },
  { secret = EVENTS_SECRET, timestamp = 1_797_000_000 } = {},
): string {
  const checksum = createHash("sha256")
    .update(`${tx.id}${tx.status}${tx.amountInCents}${timestamp}${secret}`)
    .digest("hex")
    .toUpperCase();
  return JSON.stringify({
    event: "transaction.updated",
    data: {
      transaction: {
        id: tx.id,
        amount_in_cents: tx.amountInCents,
        reference: tx.reference,
        currency: "COP",
        payment_method_type: "PSE",
        status: tx.status,
      },
    },
    environment: "test",
    signature: { properties: ["transaction.id", "transaction.status", "transaction.amount_in_cents"], checksum },
    timestamp,
    sent_at: "2026-12-18T15:10:05.000Z",
  });
}
