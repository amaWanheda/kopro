import "server-only";

import { z } from "zod";

import type { ActionResult } from "@/lib/action-result";
import { paymentIntentInputSchema } from "@/lib/validation/payment";

import type { ResidentSession } from "../auth/resident-session";
import type { Db } from "../auth/types";
import { safeErrorDetail, UserError } from "../errors";
import { assertRole, ForbiddenError } from "../session";

import { alertMissingParameter, BalanceUnavailableError } from "./lot-fees";
import { createPaymentIntent } from "./intents";
import { buildWebCheckout, type WebCheckout } from "./wompi/checkout";
import type { WompiEnv } from "./wompi/env";

export const CHECKOUT_ERROR = "No pudimos iniciar el pago. Intenta de nuevo.";

export type CheckoutConfig = {
  wompi: Pick<WompiEnv, "publicKey" | "integritySecret">;
  /** URL absoluta de `/portal/pagos/resultado`. */
  redirectUrl: string;
};

/**
 * Lo que hace la server action de pago, sin cookies ni variables de entorno
 * para poder probarlo: valida la entrada con Zod, revisa el rol, crea (o
 * reutiliza) el intento con el monto recalculado en el servidor y devuelve el
 * Web Checkout firmado. Proyecto, lote y residente salen solo de la sesión.
 *
 * La configuración se lee después de validar: sin llaves no se crea un
 * intento huérfano.
 */
export async function startCheckout(
  db: Db,
  session: ResidentSession,
  input: unknown,
  deps: { config: () => CheckoutConfig; now?: Date; today?: string; newReference?: () => string },
): Promise<ActionResult<WebCheckout>> {
  try {
    assertRole(session, ["residente"]);
    const parsed = paymentIntentInputSchema.parse(input);
    const { wompi, redirectUrl } = deps.config();
    const intent = await createPaymentIntent(db, session, parsed, deps);
    return { ok: true, data: buildWebCheckout(wompi, intent, redirectUrl) };
  } catch (error) {
    if (error instanceof z.ZodError) return { ok: false, error: error.issues[0]?.message ?? CHECKOUT_ERROR };
    if (error instanceof BalanceUnavailableError) {
      // No se cobra sin poder liquidar la mora: mensaje genérico y alerta para la administración.
      await alertMissingParameter(db, { projectId: session.projectId, lotId: session.lotId }, error.reason);
      return { ok: false, error: error.message };
    }
    if (error instanceof UserError || error instanceof ForbiddenError) return { ok: false, error: error.message };
    console.error(`[portal] falló el inicio del pago: ${safeErrorDetail(error)}`);
    return { ok: false, error: CHECKOUT_ERROR };
  }
}
