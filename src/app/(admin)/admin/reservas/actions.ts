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
import { notifyCreditNoteRequested } from "@/server/jobs/inngest";
import { decideReservation } from "@/server/reservations/bookings";
import {
  recordReservationRefund,
  refundSummary,
} from "@/server/reservations/refunds";
import {
  createClosure,
  createZone,
  endClosureEarly,
  reviewClosure,
  setZoneStatus,
  updateZone,
} from "@/server/reservations/zones";
import { assertSectionAvailable } from "@/server/sections";

/** Prefijo de los avisos de un cierre: cada reserva que se cancelaría es un aviso con su id. */
const CANCEL_NOTICE = "cancel:";
/** Aviso del cierre con las devoluciones que generaría (solo informativo). */
const REFUND_NOTICE = "refunds";

/** Crea una zona del proyecto de la sesión. */
export async function createZoneAction(
  renderedProjectId: unknown,
  data: FormData,
): Promise<ActionResult> {
  return runProjectAction(
    "createReservationZone",
    WRITE_ROLES,
    renderedProjectId,
    async ({ db, session }) => {
      assertSectionAvailable("admin", "reservas");
      await createZone(db, session, zoneSchema.parse(zoneFromForm(data)));
      return null;
    },
  );
}

/** Cambia las condiciones de una zona. Las reservas ya hechas no cambian. */
export async function updateZoneAction(
  renderedProjectId: unknown,
  zoneId: unknown,
  data: FormData,
): Promise<ActionResult> {
  return runProjectAction(
    "updateReservationZone",
    WRITE_ROLES,
    renderedProjectId,
    async ({ db, session }) => {
      assertSectionAvailable("admin", "reservas");
      await updateZone(
        db,
        session,
        zoneIdSchema.parse(zoneId),
        zoneSchema.parse(zoneFromForm(data)),
      );
      return null;
    },
  );
}

/** Activa o desactiva una zona. */
export async function setZoneStatusAction(
  renderedProjectId: unknown,
  zoneId: unknown,
  active: unknown,
): Promise<ActionResult> {
  return runProjectAction(
    "setReservationZoneStatus",
    WRITE_ROLES,
    renderedProjectId,
    async ({ db, session }) => {
      assertSectionAvailable("admin", "reservas");
      await setZoneStatus(
        db,
        session,
        zoneIdSchema.parse(zoneId),
        active === true ? "active" : "inactive",
      );
      return null;
    },
  );
}

/** Revisión del cierre: cada reserva que se cancelaría, para pedir confirmación. */
export async function reviewClosureAction(
  renderedProjectId: unknown,
  data: FormData,
): Promise<ActionResult<ReviewNotice[]>> {
  return runProjectQuery(
    "reviewReservationClosure",
    WRITE_ROLES,
    renderedProjectId,
    async ({ db, session }) => {
      assertSectionAvailable("admin", "reservas");
      const conflicts = await reviewClosure(
        db,
        session,
        closureSchema.parse(Object.fromEntries(data)),
        new Date(),
      );
      const notices: ReviewNotice[] = conflicts.map((c) => ({
        kind: `${CANCEL_NOTICE}${c.id}`,
        message: `Se cancelará la reserva ${STATUS_TEXT[c.status]}${c.refund > 0 ? " y pagada" : ""} de la manzana ${c.blockNumber}, lote ${c.lotNumber}: ${formatDateTimeRange(c.start, c.end)}`,
      }));
      const paid = conflicts.filter((c) => c.refund > 0);
      if (paid.length > 0) {
        notices.push({
          kind: REFUND_NOTICE,
          message: `${refundSummary(
            paid.length,
            paid.reduce((sum, c) => sum + c.refund, 0),
          )} Regístralas en «Devoluciones pendientes» cuando las hagas.`,
        });
      }
      return notices;
    },
  );
}

const STATUS_TEXT = {
  pending: "pendiente",
  awaiting_payment: "pendiente de pago",
  confirmed: "confirmada",
} as const;

/** Cierra la zona por mantenimiento y cancela, con el mismo motivo, las reservas confirmadas en la revisión. */
export async function createClosureAction(
  renderedProjectId: unknown,
  data: FormData,
  accepted: string[],
): Promise<ActionResult> {
  return runProjectAction(
    "createReservationClosure",
    WRITE_ROLES,
    renderedProjectId,
    async ({ db, session }) => {
      assertSectionAvailable("admin", "reservas");
      const confirmed = accepted
        .filter((k) => k.startsWith(CANCEL_NOTICE))
        .map((k) => reservationIdSchema.parse(k.slice(CANCEL_NOTICE.length)));
      await createClosure(
        db,
        session,
        closureSchema.parse(Object.fromEntries(data)),
        confirmed,
        new Date(),
      );
      return null;
    },
  );
}

/** Termina antes un cierre por mantenimiento. */
export async function endClosureAction(
  renderedProjectId: unknown,
  closureId: unknown,
): Promise<ActionResult> {
  return runProjectAction(
    "endReservationClosure",
    WRITE_ROLES,
    renderedProjectId,
    async ({ db, session }) => {
      assertSectionAvailable("admin", "reservas");
      await endClosureEarly(
        db,
        session,
        closureIdSchema.parse(closureId),
        new Date(),
      );
      return null;
    },
  );
}

/** Aprueba una reserva pendiente. */
export async function approveReservationAction(
  renderedProjectId: unknown,
  reservationId: unknown,
): Promise<ActionResult> {
  return runProjectAction(
    "approveReservation",
    WRITE_ROLES,
    renderedProjectId,
    async ({ db, session }) => {
      assertSectionAvailable("admin", "reservas");
      await decideReservation(
        db,
        session,
        reservationIdSchema.parse(reservationId),
        "approve",
        null,
        new Date(),
      );
      return null;
    },
  );
}

/** Rechaza (si está pendiente) o cancela una reserva, con un motivo que ve el residente. */
export async function rejectOrCancelReservationAction(
  renderedProjectId: unknown,
  reservationId: unknown,
  decision: unknown,
  data: FormData,
): Promise<ActionResult> {
  return runProjectAction(
    "rejectOrCancelReservation",
    WRITE_ROLES,
    renderedProjectId,
    async ({ db, session }) => {
      assertSectionAvailable("admin", "reservas");
      const { reason } = statusReasonFormSchema.parse({
        reason: data.get("reason"),
      });
      await decideReservation(
        db,
        session,
        reservationIdSchema.parse(reservationId),
        decision === "reject" ? "reject" : "cancel",
        reason,
        new Date(),
      );
      return null;
    },
  );
}

/**
 * Registra una devolución hecha fuera de Kopro (fecha, medio y referencia).
 * Cierra su alerta y deja la solicitud de nota crédito; la nota se emite en
 * segundo plano después de confirmar.
 */
export async function recordReservationRefundAction(
  renderedProjectId: unknown,
  data: FormData,
): Promise<ActionResult> {
  return runProjectAction(
    "recordReservationRefund",
    WRITE_ROLES,
    renderedProjectId,
    async ({ db, session }) => {
      assertSectionAvailable("admin", "reservas");
      const { creditNoteRequestId } = await recordReservationRefund(
        db,
        session,
        Object.fromEntries(data),
      );
      await notifyCreditNoteRequested({
        projectId: session.projectId,
        requestId: creditNoteRequestId,
      });
      return null;
    },
  );
}
