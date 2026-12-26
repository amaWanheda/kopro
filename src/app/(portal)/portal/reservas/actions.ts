"use server";

import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";

import { getDb } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { reservationIdSchema, reservationRequestSchema } from "@/lib/validation/reservations";
import { requireResidentSession } from "@/server/auth/resident-session";
import { safeErrorDetail, UserError } from "@/server/errors";
import { cancelOwnReservation, createReservation, RESERVATION_UNAVAILABLE } from "@/server/reservations/bookings";
import { assertSectionAvailable, SectionUnavailableError } from "@/server/sections";
import { ForbiddenError } from "@/server/session";

/** Errores del portal: los de la regla se muestran; cualquier otro, mensaje genérico y solo al log (sin datos personales). */
async function portalAction<T>(name: string, work: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    assertSectionAvailable("portal", "reservas");
    const data = await work();
    refresh();
    return { ok: true, data };
  } catch (error) {
    unstable_rethrow(error); // la redirección al ingreso
    if (error instanceof z.ZodError) return { ok: false, error: error.issues[0]?.message ?? "Revisa los datos." };
    if (error instanceof UserError || error instanceof SectionUnavailableError || error instanceof ForbiddenError) {
      return { ok: false, error: error.message };
    }
    console.error(`[portal] falló ${name}: ${safeErrorDetail(error)}`);
    return { ok: false, error: RESERVATION_UNAVAILABLE };
  }
}

/**
 * Reserva una zona para el lote y el residente de la sesión. Del cliente solo
 * llegan la zona, el día, la hora, la duración y las personas; el servidor
 * comprueba todas las condiciones.
 */
export async function createReservationAction(data: FormData): Promise<ActionResult<{ status: "pending" | "confirmed" }>> {
  return portalAction("createReservation", async () => {
    assertSectionAvailable("portal", "reservas");
    const session = await requireResidentSession();
    const input = reservationRequestSchema.parse(Object.fromEntries(data));
    const { status } = await createReservation(getDb(), session, input, new Date());
    return { status };
  });
}

/** Cancela una reserva propia, dentro del plazo. */
export async function cancelReservationAction(reservationId: unknown): Promise<ActionResult> {
  return portalAction("cancelReservation", async () => {
    assertSectionAvailable("portal", "reservas");
    const session = await requireResidentSession();
    await cancelOwnReservation(getDb(), session, reservationIdSchema.parse(reservationId), new Date());
    return null;
  });
}
