import { getDb } from "@/db/client";
import { safeErrorDetail } from "@/server/errors";
import { notifyCreditNoteRequested, notifyPaymentApproved } from "@/server/jobs/inngest";
import { handleWompiWebhook } from "@/server/payments/webhook";
import { getTransaction } from "@/server/payments/wompi/client";
import { getWompiEnv } from "@/server/payments/wompi/env";

/** Eventos de 64 KB o menos: un `transaction.updated` pesa ~1 KB. */
const MAX_BODY_BYTES = 64 * 1024;

/**
 * Webhook de Wompi (URL de eventos del panel de Wompi). Solo respuestas sin
 * cuerpo: 200 si se procesó o no aplica, 400 si no es un evento, 401 si la
 * firma no es válida, 503 para que Wompi reintente.
 */
export async function POST(request: Request): Promise<Response> {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) return new Response(null, { status: 413 });
  const body = await request.text();
  if (body.length > MAX_BODY_BYTES) return new Response(null, { status: 413 });

  let config: ReturnType<typeof getWompiEnv>;
  try {
    config = getWompiEnv();
  } catch (error) {
    console.error(`[webhook] configuración de Wompi inválida: ${safeErrorDetail(error)}`);
    return new Response(null, { status: 503 });
  }

  const status = await handleWompiWebhook(getDb(), body, request.headers.get("x-event-checksum"), {
    eventsSecret: config.eventsSecret,
    environment: config.environment,
    getTransaction: (id) => getTransaction({ config }, id),
    // Después de confirmar el pago: la facturación automática (Inngest). Nunca afecta al pago.
    onPaymentApproved: notifyPaymentApproved,
    // Después de confirmar la reversión de un pago: su nota crédito (Inngest).
    onCreditNoteRequested: notifyCreditNoteRequested,
  });
  return new Response(null, { status });
}
