import "server-only";

import { createHash } from "node:crypto";

import { copToCents } from "@/lib/money";

/** Única moneda que admite Wompi Colombia. */
export const WOMPI_CURRENCY = "COP";

export type IntegrityInput = {
  /** Referencia del intento de pago (`payment_intents.reference`). */
  reference: string;
  /** Pesos COP enteros; se convierten a centavos aquí. */
  amountCop: number;
  /** Fecha de expiración opcional del checkout, en ISO 8601 UTC. */
  expirationTime?: Date;
};

/**
 * Firma de integridad del checkout de Wompi: SHA-256 en hex de
 * `<referencia><monto en centavos><moneda>[<expiración>]<secreto de integridad>`,
 * sin separadores (https://docs.wompi.co/docs/colombia/widget-checkout-web/).
 * Se calcula solo en el servidor: el secreto nunca llega al navegador.
 */
export function integritySignature(input: IntegrityInput, integritySecret: string): string {
  if (!integritySecret) throw new Error("Falta el secreto de integridad de Wompi.");
  if (!input.reference) throw new Error("Falta la referencia del pago.");
  const amountInCents = copToCents(input.amountCop);
  const expiration = input.expirationTime ? input.expirationTime.toISOString() : "";
  return createHash("sha256")
    .update(`${input.reference}${amountInCents}${WOMPI_CURRENCY}${expiration}${integritySecret}`, "utf8")
    .digest("hex");
}
