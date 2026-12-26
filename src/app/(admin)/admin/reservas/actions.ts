"use server";

import { WRITE_ROLES } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import { formatDateTimeRange } from "@/lib/dates";
import type { ReviewNotice } from "@/lib/review-notice";
import {
  closureIdSchema,
  closureSchema,
  reservationIdSchema,
  statusReasonFormSchema,
  zoneFromForm,
  zoneIdSchema,
  zoneSchema,
} from "@/lib/validation/reservations";
import { runProjectAction, runProjectQuery } from "@/server/admin-action";
import { decideReservation } from "@/server/reservations/bookings";
import { createClosure, createZone, endClosureEarly, reviewClosure, setZoneStatus, updateZone } from "@/server/reservations/zones";
import { assertSectionAvailable } from "@/server/sections";

/** Prefijo de los avisos de un cierre: cada reserva que se cancelaría es un aviso con su id. */
const CANCEL_NOTICE = "cancel:";

/** Crea una zona del proyecto de la sesión. */
export async function createZoneAction(renderedProjectId: unknown, data: FormData): Promise<ActionResult> {
  return runProjectAction("createReservationZone", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "reservas");
    await createZone(db, session, zoneSchema.parse(zoneFromForm(data)));
    return null;
  });
}

/** Cambia las condiciones de una zona. Las reservas ya hechas no cambian. */
export async function updateZoneAction(renderedProjectId: unknown, zoneId: unknown, data: FormData): Promise<ActionResult> {
  return runProjectAction("updateReservationZone", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "reservas");
    await updateZone(db, session, zoneIdSchema.parse(zoneId), zoneSchema.parse(zoneFromForm(data)));
    return null;
  });
}

/** Activa o desactiva una zona. */
export async function setZoneStatusAction(renderedProjectId: unknown, zoneId: unknown, active: unknown): Promise<ActionResult> {
  return runProjectAction("setReservationZoneStatus", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "reservas");
    await setZoneStatus(db, session, zoneIdSchema.parse(zoneId), active === true ? "active" : "inactive");
    return null;
  });
}

/** Revisión del cierre: cada reserva que se cancelaría, para pedir confirmación. */
export async function reviewClosureAction(renderedProjectId: unknown, data: FormData): Promise<ActionResult<ReviewNotice[]>> {
  return runProjectQuery("reviewReservationClosure", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "reservas");
    const conflicts = await reviewClosure(db, session, closureSchema.parse(Object.fromEntries(data)), new Date());
    return conflicts.map((c) => ({
      kind: `${CANCEL_NOTICE}${c.id}`,
      message: `Se cancelará la reserva ${c.status === "pending" ? "pendiente" : "confirmada"} de la manzana ${c.blockNumber}, lote ${c.lotNumber}: ${formatDateTimeRange(c.start, c.end)}`,
    }));
  });
}

/** Cierra la zona por mantenimiento y cancela, con el mismo motivo, las reservas confirmadas en la revisión. */
export async function createClosureAction(renderedProjectId: unknown, data: FormData, accepted: string[]): Promise<ActionResult> {
  return runProjectAction("createReservationClosure", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "reservas");
    const confirmed = accepted.filter((k) => k.startsWith(CANCEL_NOTICE)).map((k) => reservationIdSchema.parse(k.slice(CANCEL_NOTICE.length)));
    await createClosure(db, session, closureSchema.parse(Object.fromEntries(data)), confirmed, new Date());
    return null;
  });
}

/** Termina antes un cierre por mantenimiento. */
export async function endClosureAction(renderedProjectId: unknown, closureId: unknown): Promise<ActionResult> {
  return runProjectAction("endReservationClosure", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "reservas");
    await endClosureEarly(db, session, closureIdSchema.parse(closureId), new Date());
    return null;
  });
}

/** Aprueba una reserva pendiente. */
export async function approveReservationAction(renderedProjectId: unknown, reservationId: unknown): Promise<ActionResult> {
  return runProjectAction("approveReservation", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "reservas");
    await decideReservation(db, session, reservationIdSchema.parse(reservationId), "approve", null, new Date());
    return null;
  });
}

/** Rechaza (si está pendiente) o cancela una reserva, con un motivo que ve el residente. */
export async function rejectOrCancelReservationAction(
  renderedProjectId: unknown,
  reservationId: unknown,
  decision: unknown,
  data: FormData,
): Promise<ActionResult> {
  return runProjectAction("rejectOrCancelReservation", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "reservas");
    const { reason } = statusReasonFormSchema.parse({ reason: data.get("reason") });
    await decideReservation(db, session, reservationIdSchema.parse(reservationId), decision === "reject" ? "reject" : "cancel", reason, new Date());
    return null;
  });
}
