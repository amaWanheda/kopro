import "server-only";

import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { paymentIntents, reservations, reservationZones } from "@/db/schema";
import { copToCents } from "@/lib/money";

import type { ResidentSession } from "../auth/resident-session";
import type { Db } from "../auth/types";
import { safeErrorDetail } from "../errors";
import { assertRole } from "../session";

import type { WompiTransaction } from "./wompi/client";
import { WOMPI_CURRENCY } from "./wompi/signature";

/** La reserva que se pagaba (el resultado habla de ella, no de las cuotas). */
export type CheckoutReservation = { zoneName: string; start: Date; end: Date };

export type CheckoutResult =
  | { kind: "approved" | "declined" | "pending"; reference: string; amount: number; reservation?: CheckoutReservation }
  /** Sin id, transacción inexistente, de otro lote o Wompi sin respuesta. */
  | { kind: "unknown" };

const transactionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);

/**
 * Estado de la transacción a la que volvió el residente desde Wompi. SOLO LEE:
 * no registra el pago ni cambia saldos ni el intento (eso lo hace el webhook).
 * La transacción debe ser de un intento del residente, lote y proyecto de la sesión.
 */
export async function getCheckoutResult(
  db: Db,
  session: ResidentSession,
  transactionId: unknown,
  deps: { getTransaction: (id: string) => Promise<WompiTransaction | null> },
): Promise<CheckoutResult> {
  assertRole(session, ["residente"]);
  const id = transactionIdSchema.safeParse(transactionId);
  if (!id.success) return { kind: "unknown" };

  let tx: WompiTransaction | null;
  try {
    tx = await deps.getTransaction(id.data);
  } catch (error) {
    console.error(`[portal] no se pudo consultar Wompi: ${safeErrorDetail(error)}`);
    return { kind: "unknown" };
  }
  if (!tx) return { kind: "unknown" };

  const [intent] = await db
    .select({ reference: paymentIntents.reference, amount: paymentIntents.amount, reservationId: paymentIntents.reservationId })
    .from(paymentIntents)
    .where(
      and(
        eq(paymentIntents.reference, tx.reference),
        eq(paymentIntents.projectId, session.projectId),
        eq(paymentIntents.lotId, session.lotId),
        eq(paymentIntents.residentId, session.residentId),
      ),
    );
  if (!intent) return { kind: "unknown" };

  if (tx.currency !== WOMPI_CURRENCY || tx.amountInCents !== copToCents(intent.amount)) {
    // La referencia no es dato personal; el monto distinto lo revisa el webhook.
    console.error(`[portal] la transacción de ${intent.reference} no coincide con el intento`);
    return { kind: "unknown" };
  }

  const kind = tx.status === "approved" ? "approved" : tx.status === "pending" ? "pending" : "declined";
  let reservation: CheckoutReservation | null = null;
  if (intent.reservationId) {
    const [row] = await db
      .select({ zoneName: reservationZones.name, start: reservations.startsAt, end: reservations.endsAt })
      .from(reservations)
      .innerJoin(reservationZones, and(eq(reservationZones.projectId, reservations.projectId), eq(reservationZones.id, reservations.zoneId)))
      .where(and(eq(reservations.projectId, session.projectId), eq(reservations.id, intent.reservationId)));
    reservation = row ?? null;
  }
  // Solo el pago de una reserva lleva `reservation`: el de cuotas queda como siempre.
  return { kind, reference: intent.reference, amount: intent.amount, ...(reservation ? { reservation } : {}) };
}
