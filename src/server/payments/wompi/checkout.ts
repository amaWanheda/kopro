import "server-only";

import { copToCents } from "@/lib/money";

import type { WompiEnv } from "./env";
import { integritySignature, WOMPI_CURRENCY } from "./signature";

/**
 * Formulario del Web Checkout de Wompi: `GET https://checkout.wompi.co/p/`.
 * La misma URL para sandbox y producción; el ambiente lo da la llave pública
 * (https://docs.wompi.co/docs/colombia/widget-checkout-web/).
 */
export const WOMPI_CHECKOUT_URL = "https://checkout.wompi.co/p/";

export type WebCheckout = {
  action: typeof WOMPI_CHECKOUT_URL;
  /** Campos ocultos del formulario, en el orden de la documentación. */
  fields: { name: string; value: string }[];
};

/**
 * Datos del Web Checkout para un intento ya creado: los campos obligatorios,
 * `redirect-url` y `expiration-time` (ISO 8601 UTC, también en la firma). No se
 * envían datos del residente (Ley 1581): Wompi los pide en su propia página.
 */
export function buildWebCheckout(
  config: Pick<WompiEnv, "publicKey" | "integritySecret">,
  intent: { reference: string; amount: number; expiresAt: Date },
  redirectUrl: string,
): WebCheckout {
  const amountInCents = copToCents(intent.amount);
  const signed = { reference: intent.reference, amountCop: intent.amount, expirationTime: intent.expiresAt };
  return {
    action: WOMPI_CHECKOUT_URL,
    fields: [
      { name: "public-key", value: config.publicKey },
      { name: "currency", value: WOMPI_CURRENCY },
      { name: "amount-in-cents", value: String(amountInCents) },
      { name: "reference", value: intent.reference },
      {
        name: "signature:integrity",
        value: integritySignature(signed, config.integritySecret),
      },
      { name: "redirect-url", value: redirectUrl },
      { name: "expiration-time", value: intent.expiresAt.toISOString() },
    ],
  };
}
