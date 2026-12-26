"use server";

import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";

import { getDb } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import {
  reservationIdSchema,
  reservationRequestSchema,
} from "@/lib/validation/reservations";
import { getAppUrl } from "@/server/app-url";
import { requireResidentSession } from "@/server/auth/resident-session";
import { safeErrorDetail, UserError } from "@/server/errors";
import type { CheckoutConfig } from "@/server/payments/start-checkout";
import {
  buildWebCheckout,
  type WebCheckout,
} from "@/server/payments/wompi/checkout";
import { getWompiEnv } from "@/server/payments/wompi/env";
import {
  cancelOwnReservation,
  createReservation,
  RESERVATION_UNAVAILABLE,
  startReservationPayment,
} from "@/server/reservations/bookings";
import {
  assertSectionAvailable,
  SectionUnavailableError,
} from "@/server/sections";
import { ForbiddenError } from "@/server/session";

import { PAYMENT_RESULT_PATH } from "../pagar/paths";

/** Errores del portal: los de la regla se muestran; cualquier otro, mensaje genérico y solo al log (sin datos personales). */
async function portalAction<T>(
  name: string,
  work: () => Promise<T>,
): Promise<ActionResult<T>> {
  try {
    assertSectionAvailable("portal", "reservas");
    const data = await work();
    refresh();
    return { ok: true, data };
  } catch (error) {
    unstable_rethrow(error); // la redirección al ingreso
    if (error instanceof z.ZodError)
      return {
        ok: false,
        error: error.issues[0]?.message ?? "Revisa los datos.",
      };
    if (
      error instanceof UserError ||
      error instanceof SectionUnavailableError ||
      error instanceof ForbiddenError
    ) {
      return { ok: false, error: error.message };
    }
    console.error(`[portal] falló ${name}: ${safeErrorDetail(error)}`);
    return { ok: false, error: RESERVATION_UNAVAILABLE };
  }
}

/** Llaves de Wompi y URL de regreso: las mismas del pago de cuotas. */
function checkoutConfig(): CheckoutConfig {
  return {
    wompi: getWompiEnv(),
    redirectUrl: `${getAppUrl()}${PAYMENT_RESULT_PATH}`,
  };
}

/**
 * Reserva una zona para el lote y el residente de la sesión. Del cliente solo
 * llegan la zona, el día, la hora, la duración y las personas; el servidor
 * comprueba todas las condiciones y fija el valor. En una zona con costo sin
 * aprobación devuelve el checkout firmado: el horario queda apartado mientras paga.
 */
export async function createReservationAction(data: FormData): Promise<
  ActionResult<{
    status: "pending" | "awaiting_payment" | "confirmed";
    checkout: WebCheckout | null;
  }>
> {
  return portalAction("createReservation", async () => {
    assertSectionAvailable("portal", "reservas");
    const session = await requireResidentSession();
    const input = reservationRequestSchema.parse(Object.fromEntries(data));
    const created = await createReservation(
      getDb(),
      session,
      input,
      new Date(),
    );
    if (!created.intent) return { status: created.status, checkout: null };
    // Si faltaran las llaves, el horario sigue apartado y puede pagar luego con «Pagar».
    const config = checkoutConfig();
    return {
      status: created.status,
      checkout: buildWebCheckout(
        config.wompi,
        created.intent,
        config.redirectUrl,
      ),
    };
  });
}

/** Abre (o reabre) el pago de una reserva propia apartada. El monto sale de la reserva. */
export async function payReservationAction(
  reservationId: unknown,
): Promise<ActionResult<WebCheckout>> {
  return portalAction("payReservation", async () => {
    assertSectionAvailable("portal", "reservas");
    const session = await requireResidentSession();
    const id = reservationIdSchema.parse(reservationId);
    // Sin llaves no se crea un intento huérfano.
    const config = checkoutConfig();
    const intent = await startReservationPayment(
      getDb(),
      session,
      id,
      new Date(),
    );
    return buildWebCheckout(config.wompi, intent, config.redirectUrl);
  });
}

/** Cancela una reserva propia, dentro del plazo. */
export async function cancelReservationAction(
  reservationId: unknown,
): Promise<ActionResult> {
  return portalAction("cancelReservation", async () => {
    assertSectionAvailable("portal", "reservas");
    const session = await requireResidentSession();
    await cancelOwnReservation(
      getDb(),
      session,
      reservationIdSchema.parse(reservationId),
      new Date(),
    );
    return null;
  });
}
