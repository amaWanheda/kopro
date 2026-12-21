import "server-only";

import { z } from "zod";

import type { PAYMENT_INTENT_STATUSES } from "@/db/schema";

import type { WompiEnv } from "./env";

export type WompiTransactionStatus = (typeof PAYMENT_INTENT_STATUSES)[number];

/** Estados de transacción documentados por Wompi. `PENDING` es el único no final. */
const WOMPI_STATUSES = ["PENDING", "APPROVED", "DECLINED", "VOIDED", "ERROR"] as const;

const STATUS_FROM_WOMPI: Record<(typeof WOMPI_STATUSES)[number], WompiTransactionStatus> = {
  PENDING: "pending",
  APPROVED: "approved",
  DECLINED: "declined",
  VOIDED: "voided",
  ERROR: "error",
};

/**
 * Lo que guardamos de `GET /v1/transactions/{id}`. Zod descarta el resto de la
 * respuesta (correo del cliente, datos del medio de pago): Ley 1581, solo lo mínimo.
 */
const transactionResponseSchema = z.object({
  data: z.object({
    id: z.string().min(1),
    reference: z.string().min(1),
    status: z.enum(WOMPI_STATUSES),
    status_message: z.string().nullish(),
    amount_in_cents: z.number().int().nonnegative(),
    currency: z.string(),
    payment_method_type: z.string().nullish(),
    // La documentación no los muestra en la consulta por id: no se exigen.
    created_at: z.iso.datetime({ offset: true }).nullish(),
    finalized_at: z.iso.datetime({ offset: true }).nullish(),
  }),
});

export type WompiTransaction = {
  id: string;
  reference: string;
  status: WompiTransactionStatus;
  statusMessage: string | null;
  amountInCents: number;
  currency: string;
  /** `PSE`, `CARD`, `NEQUI`... */
  paymentMethodType: string | null;
  createdAt: Date | null;
  /** Cuándo llegó a su estado final, si Wompi lo informa. */
  finalizedAt: Date | null;
};

/** Fallo al hablar con Wompi. El mensaje solo lleva el código HTTP o el tipo de fallo. */
export class WompiApiError extends Error {
  constructor(
    message: string,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = "WompiApiError";
  }
}

export type WompiClientDeps = {
  config: Pick<WompiEnv, "apiBaseUrl" | "privateKey">;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

/** Los ids de Wompi son del estilo `1234-1610641025-49201`; no se admite nada que altere la ruta. */
const transactionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);

/**
 * Consulta una transacción por id con la llave privada (Bearer). Wompi ya no
 * acepta consultas sin llave o con la pública. Devuelve null si no existe (404).
 * Solo para el servidor: el navegador nunca consulta transacciones.
 */
export async function getTransaction(
  deps: WompiClientDeps,
  transactionId: string,
): Promise<WompiTransaction | null> {
  if (!transactionIdSchema.safeParse(transactionId).success) {
    throw new WompiApiError("Id de transacción inválido.");
  }
  const doFetch = deps.fetch ?? fetch;
  let response: Response;
  try {
    response = await doFetch(`${deps.config.apiBaseUrl}/transactions/${transactionId}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${deps.config.privateKey}`, Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(deps.timeoutMs ?? 10_000),
    });
  } catch (error) {
    // Nunca el error original: podría incluir la petición con la llave.
    const kind = error instanceof Error && error.name === "TimeoutError" ? "tiempo agotado" : "error de red";
    throw new WompiApiError(`No se pudo consultar Wompi (${kind}).`);
  }

  if (response.status === 404) return null;
  if (!response.ok) {
    throw new WompiApiError(`Wompi respondió ${response.status}.`, response.status);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new WompiApiError("Wompi respondió algo que no es JSON.", response.status);
  }
  const parsed = transactionResponseSchema.safeParse(body);
  if (!parsed.success) {
    // Solo las rutas de los campos, nunca sus valores.
    const fields = [...new Set(parsed.error.issues.map((i) => i.path.join(".")))].join(", ");
    throw new WompiApiError(`Respuesta de Wompi inesperada (${fields}).`, response.status);
  }

  const tx = parsed.data.data;
  if (tx.id !== transactionId) {
    throw new WompiApiError("Wompi devolvió otra transacción.", response.status);
  }
  return {
    id: tx.id,
    reference: tx.reference,
    status: STATUS_FROM_WOMPI[tx.status],
    statusMessage: tx.status_message ?? null,
    amountInCents: tx.amount_in_cents,
    currency: tx.currency,
    paymentMethodType: tx.payment_method_type ?? null,
    createdAt: tx.created_at ? new Date(tx.created_at) : null,
    finalizedAt: tx.finalized_at ? new Date(tx.finalized_at) : null,
  };
}
