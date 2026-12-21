"use server";

import { unstable_rethrow } from "next/navigation";

import { getDb } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { getAppUrl } from "@/server/app-url";
import { requireResidentSession } from "@/server/auth/resident-session";
import { safeErrorDetail } from "@/server/errors";
import { CHECKOUT_ERROR, startCheckout } from "@/server/payments/start-checkout";
import type { WebCheckout } from "@/server/payments/wompi/checkout";
import { getWompiEnv } from "@/server/payments/wompi/env";

import { PAYMENT_RESULT_PATH } from "./paths";

/**
 * Inicia el pago con el monto que eligió el residente (total o abono). El
 * servidor recalcula saldo e imputación; del cliente solo se acepta la
 * elección, validada con Zod. Sin sesión, `requireResidentSession` redirige.
 */
export async function startCheckoutAction(input: unknown): Promise<ActionResult<WebCheckout>> {
  let session;
  try {
    session = await requireResidentSession();
  } catch (error) {
    unstable_rethrow(error); // la redirección al ingreso
    console.error(`[portal] falló la sesión al pagar: ${safeErrorDetail(error)}`);
    return { ok: false, error: CHECKOUT_ERROR };
  }
  return startCheckout(getDb(), session, input, {
    config: () => ({ wompi: getWompiEnv(), redirectUrl: `${getAppUrl()}${PAYMENT_RESULT_PATH}` }),
  });
}
