import "server-only";

import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
} from "drizzle-orm";

import type { ReservationDisplayStatus } from "@/config/reservations";
import { STAFF_ROLES, WRITE_ROLES } from "@/config/roles";
import {
  lotResidents,
  lots,
  paymentIntents,
  projects,
  type ReservationRefundStatus,
  reservationRefunds,
  reservations,
  residents,
} from "@/db/schema";
import type { ReservationRequestInput } from "@/lib/validation/reservations";

import { type AuditActor, recordAudit, recordSystemAudit } from "../audit";
import type { ResidentSession } from "../auth/resident-session";
import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { UserError } from "../errors";
import type { FeeBalance } from "../payments/balance";
import {
  createReservationIntent,
  type ReservationIntent,
  reservationPaymentInProgress,
} from "../payments/intents";
import {
  alertMissingParameter,
  BALANCE_UNAVAILABLE,
  BalanceUnavailableError,
  computeLotBalance,
} from "../payments/lot-fees";
import { assertRole } from "../session";
import { inTransaction } from "../transaction";

import {
  loadReservationPayment,
  openReservationRefund,
  type ReservationPayment,
} from "./refunds";
import {
  addDays,
  approvalHold,
  bogotaDay,
  bogotaInstant,
  cancelDeadline,
  clashesWithClosure,
  clashesWithReservation,
  dayOptions,
  directHold,
  freeIntervals,
  type Interval,
  isExpiredHold,
  isExpiredPending,
  NO_TIME_TO_PAY,
  type Occupied,
  openingWindow,
  paymentDeadline,
  reservationProblem,
  ZONE_UNAVAILABLE,
} from "./schedule";
import {
  type Closure,
  loadOpenClosures,
  loadZone,
  loadZones,
  occupyingAt,
  type Zone,
} from "./zones";

/**
 * Reservas de las zonas comunes (sección «Reservas»).
 *
 * - Proyecto, lote y residente salen siempre de la sesión.
 * - El servidor comprueba todas las condiciones al reservar con la fila de la
 *   zona bloqueada (`FOR UPDATE`): dos reservas del mismo horario no entran las dos.
 * - Orden de bloqueos (para no cruzarlos con los pagos): intento, proyecto,
 *   lote, zona, reserva. Quien no necesita uno se lo salta, pero nunca toma uno
 *   anterior después de uno posterior.
 * - Una pendiente ocupa el horario hasta su hora de inicio; si llega sin
 *   aprobarse deja de contar y se muestra como vencida (sin tarea en segundo plano).
 * - Zona con costo: sin pago no hay reserva. El valor se guarda en la reserva
 *   al crearla. Sin aprobación, el horario queda apartado (`awaiting_payment`)
 *   mientras el residente paga; con aprobación, primero aprueba la
 *   administración y desde ahí corre el plazo para pagar (24 horas, nunca más
 *   allá del inicio). Si no paga a tiempo, el apartado vence solo.
 * - El dinero de una reserva nunca se imputa a cuotas ni queda a favor del lote;
 *   una reserva sin pagar no es deuda.
 * - Un residente nunca ve quién hizo una reserva ajena: solo «Ocupado».
 * - En `audit_log`, solo identificadores, fechas y estados: sin nombres ni motivos.
 */

/** Lo que ve el residente cuando su lote está en mora y la zona no lo permite. */
export const ARREARS_MESSAGE =
  "Tu lote tiene cuotas en mora: esta zona no se puede reservar hasta que te pongas al día.";

const RESERVATION_ID = /^[0-9a-f-]{36}$/i;
const MINUTE = 60_000;

/** «En mora»: alguna cuota o multa tiene saldo pendiente y ya pasó su `graceUntil`. Función pura. */
export function lotInArrears(
  fees: readonly Pick<FeeBalance, "capital" | "interest" | "graceUntil">[],
  today: string,
): boolean {
  return fees.some((f) => f.capital + f.interest > 0 && f.graceUntil < today);
}

export function displayStatus(
  status: string,
  start: Date,
  holdUntil: Date | null,
  now: Date,
): ReservationDisplayStatus {
  if (isExpiredPending(status, start, now)) return "expired";
  if (isExpiredHold(status, holdUntil, now)) return "payment_expired";
  return status as ReservationDisplayStatus;
}

const occupying = occupyingAt;

/** Reservas de la zona que ocupan algo cerca de `range` (el tiempo libre llega a un día como mucho). */
async function loadOccupied(
  db: Db,
  projectId: string,
  zoneId: string,
  range: Interval,
  now: Date,
  options: { excludeId?: string; lock?: boolean } = {},
): Promise<Occupied[]> {
  const { excludeId, lock } = options;
  const query = db
    .select({
      start: reservations.startsAt,
      end: reservations.endsAt,
      bufferMinutes: reservations.bufferMinutes,
    })
    .from(reservations)
    .where(
      and(
        eq(reservations.projectId, projectId),
        eq(reservations.zoneId, zoneId),
        lt(
          reservations.startsAt,
          new Date(range.end.getTime() + 2 * 1440 * MINUTE),
        ),
        gt(
          reservations.endsAt,
          new Date(range.start.getTime() - 2 * 1440 * MINUTE),
        ),
        occupying(now),
        excludeId ? ne(reservations.id, excludeId) : undefined,
      ),
    );
  // Con la zona ya bloqueada: lectura con bloqueo, para ver lo último confirmado y no la instantánea.
  return lock ? query.for("update") : query;
}

/** Lo que ve el residente si ya tiene otra reserva de la zona esperando el pago. */
export const ANOTHER_HOLD_MESSAGE =
  "Ya tienes una reserva de esta zona esperando el pago: págala o cancélala antes de hacer otra.";

/** ¿El lote tiene otra reserva de la zona apartada, con su plazo para pagar aún corriendo? */
async function lotHasOpenHold(
  tx: Db,
  scope: { projectId: string; lotId: string },
  zoneId: string,
  now: Date,
  excludeId?: string,
) {
  const [row] = await tx
    .select({ id: reservations.id })
    .from(reservations)
    .where(
      and(
        eq(reservations.projectId, scope.projectId),
        eq(reservations.lotId, scope.lotId),
        eq(reservations.zoneId, zoneId),
        eq(reservations.status, "awaiting_payment"),
        gt(reservations.holdUntil, now),
        excludeId ? ne(reservations.id, excludeId) : undefined,
      ),
    );
  return row !== undefined;
}

async function checkoutTtlMinutes(tx: Db, projectId: string): Promise<number> {
  const [project] = await tx
    .select({ ttl: projects.checkoutTtlMinutes })
    .from(projects)
    .where(eq(projects.id, projectId));
  if (!project) throw new Error("El proyecto de la sesión no existe.");
  return project.ttl;
}

async function lockLot(
  tx: Db,
  projectId: string,
  lotId: string,
): Promise<void> {
  await tx
    .select({ id: lots.id })
    .from(lots)
    .where(and(eq(lots.projectId, projectId), eq(lots.id, lotId)))
    .for("update");
}

/** Falla si la zona no admite lotes en mora y el lote lo está. Sin IBC, mensaje genérico y alerta. */
async function assertNotInArrears(
  db: Db,
  scope: { projectId: string; lotId: string },
  today: string,
): Promise<void> {
  let fees: FeeBalance[];
  try {
    fees = (await computeLotBalance(db, scope, today)).fees;
  } catch (error) {
    if (!(error instanceof BalanceUnavailableError)) throw error;
    await alertMissingParameter(db, scope, error.reason);
    throw new UserError(BALANCE_UNAVAILABLE);
  }
  if (lotInArrears(fees, today)) throw new UserError(ARREARS_MESSAGE);
}

/** El residente de la sesión sigue en su lote (y no se dio de baja). */
async function residentOnLot(
  db: Db,
  session: ResidentSession,
): Promise<boolean> {
  const [link] = await db
    .select({ id: residents.id })
    .from(lotResidents)
    .innerJoin(
      residents,
      and(
        eq(residents.projectId, lotResidents.projectId),
        eq(residents.id, lotResidents.residentId),
      ),
    )
    .where(
      and(
        eq(lotResidents.projectId, session.projectId),
        eq(lotResidents.lotId, session.lotId),
        eq(lotResidents.residentId, session.residentId),
        isNull(residents.deletedAt),
      ),
    );
  return link !== undefined;
}

/** Lo que ve el residente si ya no está en el lote de su sesión. */
/** Sin configuración de la pasarela no se aparta un horario que no se podría pagar. */
export const PAYMENT_UNAVAILABLE =
  "No pudimos iniciar el pago. Intenta de nuevo más tarde.";
export const RESERVATION_UNAVAILABLE =
  "No pudimos registrar la reserva. Comunícate con la administración.";

export type CreatedReservation = {
  id: string;
  status: "pending" | "awaiting_payment" | "confirmed";
  /** Zona con costo sin aprobación: el intento para pagar ya (el horario queda apartado). */
  intent: ReservationIntent | null;
};

/**
 * Portal: reserva una zona para el lote y el residente de la sesión. En una
 * zona con costo que no requiere aprobación, la reserva queda apartada y se
 * crea su intento de pago en la misma transacción.
 */
export async function createReservation(
  db: Db,
  session: ResidentSession,
  input: ReservationRequestInput,
  now: Date,
  /** `canCharge: false`: no se puede abrir el pago (faltan las llaves de Wompi); una zona con costo no se aparta. */
  deps: { newReference?: () => string; canCharge?: boolean } = {},
): Promise<CreatedReservation> {
  assertRole(session, ["residente"]);
  const scope = { projectId: session.projectId, lotId: session.lotId };
  const preview = await loadZone(db, session.projectId, input.zoneId);
  if (!preview || preview.status !== "active")
    throw new UserError(ZONE_UNAVAILABLE);
  if (
    preview.price > 0 &&
    !preview.requiresApproval &&
    deps.canCharge === false
  )
    throw new UserError(PAYMENT_UNAVAILABLE);
  // El saldo se calcula fuera de la transacción: la alerta de IBC faltante va en la suya.
  if (!preview.allowDelinquent)
    await assertNotInArrears(db, scope, bogotaDay(now));

  const start = bogotaInstant(input.day, input.start);
  const end = new Date(start.getTime() + input.durationMinutes * MINUTE);
  return inTransaction(db, async (tx) => {
    // Lote y luego zona: el mismo orden que el pago de una reserva.
    await lockLot(tx, scope.projectId, scope.lotId);
    const zone = await loadZone(tx, session.projectId, input.zoneId, {
      lock: true,
    });
    if (!zone) throw new UserError(ZONE_UNAVAILABLE);
    if (!zone.allowDelinquent && preview.allowDelinquent)
      throw new UserError(
        "Las condiciones de la zona cambiaron. Intenta de nuevo.",
      );
    if (!(await residentOnLot(tx, session)))
      throw new UserError(RESERVATION_UNAVAILABLE);

    const [occupied, closures, [future]] = await Promise.all([
      loadOccupied(tx, session.projectId, zone.id, { start, end }, now),
      loadOpenClosures(tx, session.projectId, now, zone.id),
      tx
        .select({ n: count() })
        .from(reservations)
        .where(
          and(
            eq(reservations.projectId, session.projectId),
            eq(reservations.zoneId, zone.id),
            eq(reservations.lotId, session.lotId),
            gt(reservations.startsAt, now),
            occupying(now),
          ),
        ),
    ]);
    const problem = reservationProblem(
      { start, end, attendees: input.attendees },
      {
        zone,
        hours: zone.hours,
        now,
        occupied,
        closures,
        lotFutureCount: future?.n ?? 0,
      },
    );
    if (problem) throw new UserError(problem);

    const paysNow = zone.price > 0 && !zone.requiresApproval;
    let hold: ReturnType<typeof directHold> = null;
    if (paysNow) {
      if (await lotHasOpenHold(tx, scope, zone.id, now))
        throw new UserError(ANOTHER_HOLD_MESSAGE);
      if (deps.canCharge === false) throw new UserError(PAYMENT_UNAVAILABLE);
      hold = directHold(
        now,
        start,
        await checkoutTtlMinutes(tx, scope.projectId),
      );
      if (!hold) throw new UserError(NO_TIME_TO_PAY);
    }
    const status = paysNow
      ? ("awaiting_payment" as const)
      : zone.requiresApproval
        ? ("pending" as const)
        : ("confirmed" as const);
    const reservation = { id: crypto.randomUUID(), status };
    await tx.insert(reservations).values({
      ...reservation,
      ...scope,
      zoneId: zone.id,
      residentId: session.residentId,
      startsAt: start,
      endsAt: end,
      attendees: input.attendees,
      bufferMinutes: zone.bufferMinutes,
      cancelUntil: cancelDeadline(start, zone.cancelHoursBefore),
      price: zone.price,
      holdUntil: hold?.holdUntil ?? null,
    });
    await recordAudit(
      tx,
      { role: "residente", residentId: session.residentId },
      {
        projectId: session.projectId,
        action: "reservation.created",
        entityType: "reservation",
        entityId: reservation.id,
        after: {
          zoneId: zone.id,
          lotId: session.lotId,
          startsAt: start.toISOString(),
          endsAt: end.toISOString(),
          attendees: input.attendees,
          status,
          price: zone.price,
          holdUntil: hold?.holdUntil.toISOString() ?? null,
        },
      },
    );
    const intent = hold
      ? await createReservationIntent(
          tx,
          session,
          { id: reservation.id, price: zone.price },
          hold.intentExpiresAt,
          { now, ...deps },
        )
      : null;
    return { ...reservation, intent };
  });
}

type StoredReservation = {
  id: string;
  zoneId: string;
  lotId: string;
  residentId: string;
  start: Date;
  end: Date;
  status: (typeof reservations.$inferSelect)["status"];
  cancelUntil: Date;
  price: number;
  holdUntil: Date | null;
  paymentId: string | null;
  bufferMinutes: number;
};

/**
 * Bloquea (en este orden) el lote si se pide, la zona y la reserva: el mismo
 * orden que al reservar, al pagar y al cerrar. Null si no es del proyecto.
 */
async function lockReservation(
  tx: Db,
  projectId: string,
  reservationId: string,
  options: { lockLot?: boolean } = {},
): Promise<StoredReservation | null> {
  if (!RESERVATION_ID.test(reservationId)) return null;
  const columns = {
    id: reservations.id,
    zoneId: reservations.zoneId,
    lotId: reservations.lotId,
    residentId: reservations.residentId,
    start: reservations.startsAt,
    end: reservations.endsAt,
    status: reservations.status,
    cancelUntil: reservations.cancelUntil,
    price: reservations.price,
    holdUntil: reservations.holdUntil,
    paymentId: reservations.paymentId,
    bufferMinutes: reservations.bufferMinutes,
  };
  const where = and(
    eq(reservations.projectId, projectId),
    eq(reservations.id, reservationId),
  );
  const [found] = await tx
    .select({ zoneId: reservations.zoneId, lotId: reservations.lotId })
    .from(reservations)
    .where(where);
  if (!found) return null;
  if (options.lockLot) await lockLot(tx, projectId, found.lotId);
  await loadZone(tx, projectId, found.zoneId, { lock: true });
  const [row] = await tx
    .select(columns)
    .from(reservations)
    .where(where)
    .for("update");
  return row ?? null;
}

type NextStatus = "awaiting_payment" | "confirmed" | "rejected" | "cancelled";

async function changeStatus(
  tx: Db,
  actor: AuditActor | null,
  projectId: string,
  reservation: StoredReservation,
  status: NextStatus,
  reason: string | null,
  now: Date,
  action: string,
  extra: {
    holdUntil?: Date;
    paymentId?: string;
    audit?: Record<string, unknown>;
  } = {},
) {
  const changedBy =
    actor === null
      ? { statusChangedBySystem: true }
      : "authUserId" in actor
        ? {
            statusChangedByUserId: actor.authUserId,
            statusChangedByResidentId: null,
            statusChangedBySystem: false,
          }
        : {
            statusChangedByResidentId: actor.residentId,
            statusChangedByUserId: null,
            statusChangedBySystem: false,
          };
  await tx
    .update(reservations)
    .set({
      status,
      statusReason: reason,
      statusChangedAt: now,
      ...(actor === null
        ? { statusChangedByUserId: null, statusChangedByResidentId: null }
        : {}),
      ...changedBy,
      ...(extra.holdUntil ? { holdUntil: extra.holdUntil } : {}),
      ...(extra.paymentId ? { paymentId: extra.paymentId } : {}),
    })
    .where(
      and(
        eq(reservations.projectId, projectId),
        eq(reservations.id, reservation.id),
      ),
    );
  const entry = {
    projectId,
    action,
    entityType: "reservation" as const,
    entityId: reservation.id,
    before: { status: reservation.status },
    after: {
      status,
      reasonGiven: reason !== null,
      ...(extra.holdUntil ? { holdUntil: extra.holdUntil.toISOString() } : {}),
      ...(extra.paymentId ? { paymentId: extra.paymentId } : {}),
      ...extra.audit,
    },
  };
  if (actor) await recordAudit(tx, actor, entry);
  else await recordSystemAudit(tx, entry);
}

/** La reserva tiene su plazo para pagar corriendo. */
const holdOpen = (
  r: Pick<StoredReservation, "status" | "holdUntil">,
  now: Date,
) =>
  r.status === "awaiting_payment" && r.holdUntil !== null && r.holdUntil > now;

/** Cancela y, si estaba pagada, deja su devolución pendiente por el total (con su alerta). */
async function cancelWithRefund(
  tx: Db,
  actor: AuditActor,
  projectId: string,
  reservation: StoredReservation,
  reason: string | null,
  now: Date,
  origin: "resident_cancelled" | "staff_cancelled",
): Promise<void> {
  const refundable =
    reservation.status === "confirmed" && reservation.paymentId !== null;
  await changeStatus(
    tx,
    actor,
    projectId,
    reservation,
    "cancelled",
    reason,
    now,
    "reservation.cancelled",
    {
      audit: { refund: refundable },
    },
  );
  if (!refundable || !reservation.paymentId) return;
  const payment = await loadReservationPayment(
    tx,
    projectId,
    reservation.paymentId,
  );
  await openReservationRefund(
    tx,
    actor,
    { projectId, lotId: reservation.lotId, reservationId: reservation.id },
    payment,
    origin,
  );
}

/**
 * Portal: el residente cancela su reserva. Una apartada, mientras corre su plazo
 * para pagar, sin costo. Una pendiente o confirmada, dentro del plazo que regía
 * al reservar; si estaba pagada, se le devuelve todo. Después del plazo, no.
 */
export async function cancelOwnReservation(
  db: Db,
  session: ResidentSession,
  reservationId: string,
  now: Date,
): Promise<void> {
  assertRole(session, ["residente"]);
  await inTransaction(db, async (tx) => {
    const reservation = await lockReservation(
      tx,
      session.projectId,
      reservationId,
    );
    // Una reserva de otro lote no se distingue de una que no existe.
    if (
      !reservation ||
      reservation.lotId !== session.lotId ||
      reservation.residentId !== session.residentId
    ) {
      throw new UserError("La reserva no existe.");
    }
    const actor = {
      role: "residente" as const,
      residentId: session.residentId,
    };
    if (holdOpen(reservation, now)) {
      await changeStatus(
        tx,
        actor,
        session.projectId,
        reservation,
        "cancelled",
        null,
        now,
        "reservation.cancelled",
        { audit: { refund: false } },
      );
      return;
    }
    if (
      (reservation.status !== "pending" &&
        reservation.status !== "confirmed") ||
      reservation.start <= now
    ) {
      throw new UserError("Esta reserva ya no se puede cancelar.");
    }
    if (now > reservation.cancelUntil) {
      throw new UserError(
        "Ya pasó el plazo para cancelar esta reserva. Comunícate con la administración.",
      );
    }
    await cancelWithRefund(
      tx,
      actor,
      session.projectId,
      reservation,
      null,
      now,
      "resident_cancelled",
    );
  });
}

/**
 * Portal: abre (o retoma) el pago de una reserva apartada del residente. El
 * intento vence con la vigencia del checkout, sin pasar del fin del apartado:
 * reintentar un pago rechazado no alarga el plazo. Lote, zona y reserva bloqueados.
 */
export async function startReservationPayment(
  db: Db,
  session: ResidentSession,
  reservationId: string,
  now: Date,
  deps: { newReference?: () => string } = {},
): Promise<ReservationIntent> {
  assertRole(session, ["residente"]);
  return inTransaction(db, async (tx) => {
    const reservation = await lockReservation(
      tx,
      session.projectId,
      reservationId,
      { lockLot: true },
    );
    if (
      !reservation ||
      reservation.lotId !== session.lotId ||
      reservation.residentId !== session.residentId
    ) {
      throw new UserError("La reserva no existe.");
    }
    if (!(await residentOnLot(tx, session)))
      throw new UserError(RESERVATION_UNAVAILABLE);
    if (reservation.status !== "awaiting_payment")
      throw new UserError("Esta reserva no está esperando el pago.");
    if (!holdOpen(reservation, now) || !reservation.holdUntil) {
      throw new UserError(
        "Se venció el plazo para pagar esta reserva: el horario quedó libre.",
      );
    }
    if (
      await reservationPaymentInProgress(tx, session.projectId, reservation.id)
    ) {
      throw new UserError(
        "Tu pago de esta reserva sigue en proceso. Espera la respuesta del banco antes de intentarlo de nuevo.",
      );
    }
    const expiresAt = paymentDeadline(
      now,
      reservation.holdUntil,
      await checkoutTtlMinutes(tx, session.projectId),
    );
    if (!expiresAt) throw new UserError(NO_TIME_TO_PAY);
    return createReservationIntent(
      tx,
      session,
      { id: reservation.id, price: reservation.price },
      expiresAt,
      { now, ...deps },
    );
  });
}

/** Motivo que ve el residente cuando su pago llegó y la reserva ya no se podía confirmar. */
export const LATE_PAYMENT_REASON =
  "Tu pago llegó cuando el horario ya no estaba disponible: la reserva no se confirmó y se te devolverá el valor completo.";

export type ReservationPaymentOutcome =
  "confirmed" | "late_confirmed" | "cancelled_refund" | "refund";

/**
 * Webhook, dentro de la transacción del pago (con el intento, el proyecto y el
 * lote ya bloqueados): bloquea la zona y la reserva y decide qué pasa con ella.
 * El pago se registra siempre; aquí solo se confirma la reserva o se deja la
 * devolución pendiente. No depende del bloqueo de la sección: hay dinero cobrado.
 *
 * - Apartada con el plazo corriendo: se confirma.
 * - Apartada con el plazo vencido: se confirma si el horario sigue libre, no ha
 *   empezado y no hay cierre; si no, se cancela con un motivo claro y se devuelve todo.
 * - Ya confirmada (segundo pago), cancelada o en otro estado: la reserva no
 *   cambia y este pago se devuelve completo.
 */
export async function settleReservationPayment(
  tx: Db,
  scope: { projectId: string; lotId: string; reservationId: string },
  payment: ReservationPayment,
  now: Date,
): Promise<ReservationPaymentOutcome> {
  const reservation = await lockReservation(
    tx,
    scope.projectId,
    scope.reservationId,
  );
  if (!reservation || reservation.lotId !== scope.lotId)
    throw new Error("La reserva del pago no existe en su lote.");
  const refundScope = { ...scope, reservationId: reservation.id };

  if (reservation.status === "awaiting_payment") {
    if (holdOpen(reservation, now)) {
      await changeStatus(
        tx,
        null,
        scope.projectId,
        reservation,
        "confirmed",
        null,
        now,
        "reservation.confirmed",
        {
          paymentId: payment.id,
          audit: { late: false },
        },
      );
      return "confirmed";
    }
    // Lecturas con bloqueo: la instantánea de la transacción puede ser anterior al bloqueo de la zona.
    const interval = { start: reservation.start, end: reservation.end };
    const occupied = await loadOccupied(
      tx,
      scope.projectId,
      reservation.zoneId,
      interval,
      now,
      { excludeId: reservation.id, lock: true },
    );
    const closures = await loadOpenClosures(
      tx,
      scope.projectId,
      now,
      reservation.zoneId,
      { lock: true },
    );
    const free =
      reservation.start > now &&
      !closures.some((c) => clashesWithClosure(interval, c)) &&
      !occupied.some((o) =>
        clashesWithReservation(interval, reservation.bufferMinutes, o),
      );
    if (free) {
      await changeStatus(
        tx,
        null,
        scope.projectId,
        reservation,
        "confirmed",
        null,
        now,
        "reservation.confirmed",
        {
          paymentId: payment.id,
          audit: { late: true },
        },
      );
      return "late_confirmed";
    }
    await changeStatus(
      tx,
      null,
      scope.projectId,
      reservation,
      "cancelled",
      LATE_PAYMENT_REASON,
      now,
      "reservation.cancelled",
      {
        paymentId: payment.id,
        audit: { by: "late_payment", refund: true },
      },
    );
    await openReservationRefund(tx, null, refundScope, payment, "late_payment");
    return "cancelled_refund";
  }
  await openReservationRefund(
    tx,
    null,
    refundScope,
    payment,
    reservation.status === "confirmed" ? "extra_payment" : "late_payment",
  );
  return "refund";
}

/**
 * Webhook, al revertirse el pago de una reserva (con el pago y el lote ya
 * bloqueados): si es el que la confirmó y aún no empieza, se cancela y libera
 * el horario. No nace ninguna deuda.
 */
export async function releaseReversedReservation(
  tx: Db,
  scope: { projectId: string; lotId: string; reservationId: string },
  paymentId: string,
  now: Date,
): Promise<boolean> {
  const reservation = await lockReservation(
    tx,
    scope.projectId,
    scope.reservationId,
  );
  if (
    !reservation ||
    reservation.paymentId !== paymentId ||
    reservation.status !== "confirmed" ||
    reservation.start <= now
  )
    return false;
  await changeStatus(
    tx,
    null,
    scope.projectId,
    reservation,
    "cancelled",
    REVERSED_PAYMENT_REASON,
    now,
    "reservation.cancelled",
    {
      audit: { by: "payment_reversal", refund: false },
    },
  );
  return true;
}

/** Motivo que ve el residente cuando la pasarela anuló el pago de su reserva. */
export const REVERSED_PAYMENT_REASON =
  "La pasarela anuló el pago de esta reserva: el horario quedó libre.";

export type StaffDecision = "approve" | "reject" | "cancel";

/**
 * Panel: aprueba o rechaza una pendiente, o cancela una que aún no termina.
 * Rechazar y cancelar exigen motivo. Aprobar una con costo la deja apartada
 * con 24 horas para pagar (nunca más allá del inicio). Cancelar una pagada deja
 * su devolución pendiente por el total, sin importar el plazo.
 */
export async function decideReservation(
  db: Db,
  session: ProjectSession,
  reservationId: string,
  decision: StaffDecision,
  reason: string | null,
  now: Date,
): Promise<void> {
  assertRole(session, WRITE_ROLES);
  if (decision !== "approve" && !reason)
    throw new UserError("Escribe el motivo; lo verá el residente.", "reason");
  await inTransaction(db, async (tx) => {
    const reservation = await lockReservation(
      tx,
      session.projectId,
      reservationId,
    );
    if (!reservation) throw new UserError("La reserva no existe.");
    const actor = { authUserId: session.authUserId };
    const pendingOpen =
      reservation.status === "pending" && reservation.start > now;
    if (decision === "approve" || decision === "reject") {
      if (reservation.status === "pending" && !pendingOpen)
        throw new UserError(
          "La reserva venció sin aprobarse: ya no se puede aprobar ni rechazar.",
        );
      if (!pendingOpen) throw new UserError("La reserva ya no está pendiente.");
      if (decision === "reject") {
        await changeStatus(
          tx,
          actor,
          session.projectId,
          reservation,
          "rejected",
          reason,
          now,
          "reservation.rejected",
        );
        return;
      }
      if (reservation.price === 0) {
        await changeStatus(
          tx,
          actor,
          session.projectId,
          reservation,
          "confirmed",
          null,
          now,
          "reservation.approved",
        );
        return;
      }
      const scope = { projectId: session.projectId, lotId: reservation.lotId };
      if (
        await lotHasOpenHold(tx, scope, reservation.zoneId, now, reservation.id)
      ) {
        throw new UserError(
          "Ese lote ya tiene otra reserva de esta zona esperando el pago. Espera a que la pague o venza.",
        );
      }
      await changeStatus(
        tx,
        actor,
        session.projectId,
        reservation,
        "awaiting_payment",
        null,
        now,
        "reservation.approved",
        {
          holdUntil: approvalHold(now, reservation.start),
        },
      );
      return;
    }
    if (
      !(
        pendingOpen ||
        holdOpen(reservation, now) ||
        reservation.status === "confirmed"
      ) ||
      reservation.end <= now
    ) {
      throw new UserError("Esta reserva ya no se puede cancelar.");
    }
    await cancelWithRefund(
      tx,
      actor,
      session.projectId,
      reservation,
      reason,
      now,
      "staff_cancelled",
    );
  });
}

/** Devolución del pago de una reserva, como la ven el residente y el panel. */
export type RefundState = {
  status: ReservationRefundStatus;
  refundedOn: string | null;
};

/** Reserva como la ve el residente dueño. */
export type OwnReservation = {
  id: string;
  zoneName: string;
  start: Date;
  end: Date;
  attendees: number;
  status: ReservationDisplayStatus;
  reason: string | null;
  canCancel: boolean;
  cancelUntil: Date;
  /** Valor guardado al reservar; 0 si es gratis. */
  price: number;
  /** Hasta cuándo puede pagar (solo apartada con el plazo corriendo). */
  payUntil: Date | null;
  /** Apartada con el plazo corriendo y sin un pago en proceso: puede abrir Wompi. */
  canPay: boolean;
  /** Pagada (confirmada por su pago). */
  paid: boolean;
  /** Devoluciones de sus pagos: la pendiente primero. */
  refunds: RefundState[];
};

/** Devoluciones de las reservas, por reserva (la pendiente primero). */
async function refundsByReservation(
  db: Db,
  projectId: string,
  ids: readonly string[],
): Promise<Map<string, RefundState[]>> {
  const map = new Map<string, RefundState[]>();
  if (ids.length === 0) return map;
  const rows = await db
    .select({
      reservationId: reservationRefunds.reservationId,
      status: reservationRefunds.status,
      refundedOn: reservationRefunds.refundedOn,
    })
    .from(reservationRefunds)
    .where(
      and(
        eq(reservationRefunds.projectId, projectId),
        inArray(reservationRefunds.reservationId, [...ids]),
      ),
    )
    .orderBy(asc(reservationRefunds.createdAt));
  for (const r of rows) {
    const list = map.get(r.reservationId) ?? [];
    list.push({ status: r.status, refundedOn: r.refundedOn });
    map.set(
      r.reservationId,
      list.sort(
        (a, b) =>
          Number(b.status === "pending") - Number(a.status === "pending"),
      ),
    );
  }
  return map;
}

/** Reservas con un pago en proceso en Wompi (transacción conocida, sin respuesta final). */
async function paymentsInProgress(
  db: Db,
  projectId: string,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ reservationId: paymentIntents.reservationId })
    .from(paymentIntents)
    .where(
      and(
        eq(paymentIntents.projectId, projectId),
        inArray(paymentIntents.reservationId, [...ids]),
        eq(paymentIntents.status, "pending"),
        isNotNull(paymentIntents.providerTransactionId),
      ),
    );
  return new Set(
    rows.map((r) => r.reservationId).filter((id): id is string => id !== null),
  );
}

/** Bloque del día que ve el residente: «Ocupado» (sin quién) o cerrado por mantenimiento (con su motivo). */
export type BusyBlock = { start: Date; end: Date } & (
  { kind: "reserved" } | { kind: "closure"; reason: string }
);

export type DayAvailability = {
  zoneId: string;
  day: string;
  window: Interval | null;
  busy: BusyBlock[];
  free: Interval[];
  options: { start: Date; durations: number[] }[];
};

export type PortalReservations = {
  zones: (Zone & { closures: Closure[] })[];
  availability: DayAvailability | null;
  mine: OwnReservation[];
};

/** Disponibilidad de un día en una zona (portal y panel). Sin datos de quién reservó. */
async function availabilityOf(
  db: Db,
  projectId: string,
  zone: Zone,
  day: string,
  closures: readonly Closure[],
  now: Date,
): Promise<DayAvailability> {
  const window = openingWindow(day, zone.hours);
  const range = window ?? {
    start: bogotaInstant(day, 0),
    end: bogotaInstant(addDays(day, 1), 0),
  };
  const occupied = await loadOccupied(db, projectId, zone.id, range, now);
  const overlapping = (b: Interval) =>
    b.start < range.end && range.start < b.end;
  const busy: BusyBlock[] = [
    ...occupied
      .filter(overlapping)
      .map((o) => ({ start: o.start, end: o.end, kind: "reserved" as const })),
    ...closures
      .filter(overlapping)
      .map((c) => ({
        start: c.start,
        end: c.end,
        kind: "closure" as const,
        reason: c.reason,
      })),
  ].sort((a, b) => a.start.getTime() - b.start.getTime());
  return {
    zoneId: zone.id,
    day,
    window,
    busy,
    free: window ? freeIntervals(window, busy) : [],
    options: dayOptions(day, {
      zone,
      hours: zone.hours,
      now,
      occupied,
      closures,
    }),
  };
}

/** Portal: zonas activas con sus reglas y cierres, la disponibilidad del día elegido y las reservas del residente. */
export async function getPortalReservations(
  db: Db,
  session: ResidentSession,
  selection: { zoneId?: string | undefined; day?: string | undefined },
  now: Date,
): Promise<PortalReservations> {
  assertRole(session, ["residente"]);
  const [zones, closures, mineRows] = await Promise.all([
    loadZones(db, session.projectId, { onlyActive: true }),
    loadOpenClosures(db, session.projectId, now),
    db
      .select({
        id: reservations.id,
        zoneId: reservations.zoneId,
        start: reservations.startsAt,
        end: reservations.endsAt,
        attendees: reservations.attendees,
        status: reservations.status,
        reason: reservations.statusReason,
        cancelUntil: reservations.cancelUntil,
        price: reservations.price,
        holdUntil: reservations.holdUntil,
        paymentId: reservations.paymentId,
      })
      .from(reservations)
      .where(
        and(
          eq(reservations.projectId, session.projectId),
          eq(reservations.lotId, session.lotId),
          eq(reservations.residentId, session.residentId),
          gte(
            reservations.endsAt,
            new Date(now.getTime() - 30 * 1440 * MINUTE),
          ),
        ),
      )
      .orderBy(desc(reservations.startsAt))
      .limit(50),
  ]);
  const zoneNames = new Map(
    (await loadZones(db, session.projectId)).map((z) => [z.id, z.name]),
  );
  const withClosures = zones.map((z) => ({
    ...z,
    closures: closures.filter((c) => c.zoneId === z.id),
  }));
  const selected = withClosures.find((z) => z.id === selection.zoneId);
  const day = selection.day ?? bogotaDay(now);
  const ids = mineRows.map((r) => r.id);
  const [refunds, inProgress] = await Promise.all([
    refundsByReservation(db, session.projectId, ids),
    paymentsInProgress(db, session.projectId, ids),
  ]);
  return {
    zones: withClosures,
    availability: selected
      ? await availabilityOf(
          db,
          session.projectId,
          selected,
          day,
          selected.closures,
          now,
        )
      : null,
    mine: mineRows.map((r) => {
      const status = displayStatus(r.status, r.start, r.holdUntil, now);
      const awaiting = status === "awaiting_payment";
      return {
        id: r.id,
        zoneName: zoneNames.get(r.zoneId) ?? "Zona",
        start: r.start,
        end: r.end,
        attendees: r.attendees,
        status,
        reason: r.reason,
        cancelUntil: r.cancelUntil,
        canCancel:
          awaiting ||
          ((status === "pending" || status === "confirmed") &&
            r.start > now &&
            now <= r.cancelUntil),
        price: r.price,
        payUntil: awaiting ? r.holdUntil : null,
        canPay: awaiting && !inProgress.has(r.id),
        paid: r.paymentId !== null,
        refunds: refunds.get(r.id) ?? [],
      };
    }),
  };
}

/** Reserva como la ve el panel: con el lote y el residente, y si ese residente ya no está en el lote. */
export type StaffReservation = {
  id: string;
  zoneId: string;
  zoneName: string;
  start: Date;
  end: Date;
  attendees: number;
  status: ReservationDisplayStatus;
  reason: string | null;
  blockNumber: string;
  lotNumber: string;
  residentName: string;
  /** El residente que reservó ya no está en el lote (o se dio de baja): la administración decide. */
  residentLeft: boolean;
  canDecide: boolean;
  canCancel: boolean;
  price: number;
  /** Hasta cuándo puede pagar el residente (apartada con el plazo corriendo). */
  payUntil: Date | null;
  paid: boolean;
  refunds: RefundState[];
};

async function staffRows(
  db: Db,
  projectId: string,
  where: ReturnType<typeof and>,
  now: Date,
  limit: number,
): Promise<StaffReservation[]> {
  const rows = await db
    .select({
      id: reservations.id,
      zoneId: reservations.zoneId,
      start: reservations.startsAt,
      end: reservations.endsAt,
      attendees: reservations.attendees,
      status: reservations.status,
      reason: reservations.statusReason,
      blockNumber: lots.blockNumber,
      lotNumber: lots.lotNumber,
      residentName: residents.fullName,
      residentDeletedAt: residents.deletedAt,
      linkedLot: lotResidents.lotId,
      price: reservations.price,
      holdUntil: reservations.holdUntil,
      paymentId: reservations.paymentId,
    })
    .from(reservations)
    .innerJoin(
      lots,
      and(
        eq(lots.projectId, reservations.projectId),
        eq(lots.id, reservations.lotId),
      ),
    )
    .innerJoin(
      residents,
      and(
        eq(residents.projectId, reservations.projectId),
        eq(residents.id, reservations.residentId),
      ),
    )
    .leftJoin(
      lotResidents,
      and(
        eq(lotResidents.projectId, reservations.projectId),
        eq(lotResidents.lotId, reservations.lotId),
        eq(lotResidents.residentId, reservations.residentId),
      ),
    )
    .where(and(eq(reservations.projectId, projectId), where))
    .orderBy(asc(reservations.startsAt))
    .limit(limit);
  const zoneNames = new Map(
    (await loadZones(db, projectId)).map((z) => [z.id, z.name]),
  );
  const refunds = await refundsByReservation(
    db,
    projectId,
    rows.map((r) => r.id),
  );
  return rows.map(
    ({ residentDeletedAt, linkedLot, holdUntil, paymentId, ...r }) => {
      const status = displayStatus(r.status, r.start, holdUntil, now);
      return {
        ...r,
        zoneName: zoneNames.get(r.zoneId) ?? "Zona",
        status,
        residentLeft: linkedLot === null || residentDeletedAt !== null,
        canDecide: status === "pending",
        canCancel:
          (status === "pending" ||
            status === "awaiting_payment" ||
            status === "confirmed") &&
          r.end > now,
        payUntil: status === "awaiting_payment" ? holdUntil : null,
        paid: paymentId !== null,
        refunds: refunds.get(r.id) ?? [],
      };
    },
  );
}

/** Panel: reservas que aún no terminan y ocupan el horario (pendientes y confirmadas), de todas las zonas. */
export async function listUpcomingForStaff(
  db: Db,
  session: ProjectSession,
  now: Date,
): Promise<StaffReservation[]> {
  assertRole(session, STAFF_ROLES);
  return staffRows(
    db,
    session.projectId,
    and(gt(reservations.endsAt, now), occupying(now)),
    now,
    200,
  );
}

export type StaffAgenda = {
  zone: Zone;
  day: string;
  window: Interval | null;
  closures: Closure[];
  reservations: StaffReservation[];
};

/** Panel: agenda de una zona en un día (Bogotá): su horario, sus cierres y todas sus reservas que empiezan ese día. */
export async function getStaffAgenda(
  db: Db,
  session: ProjectSession,
  zoneId: string,
  day: string,
  now: Date,
): Promise<StaffAgenda | null> {
  assertRole(session, STAFF_ROLES);
  const zone = await loadZone(db, session.projectId, zoneId);
  if (!zone) return null;
  const from = bogotaInstant(day, 0);
  const to = bogotaInstant(addDays(day, 1), 0);
  const window = openingWindow(day, zone.hours);
  const span = {
    start: from,
    end: window && window.end > to ? window.end : to,
  };
  const [closures, rows] = await Promise.all([
    loadOpenClosures(
      db,
      session.projectId,
      new Date(Math.min(now.getTime(), from.getTime())),
      zone.id,
    ),
    staffRows(
      db,
      session.projectId,
      and(
        eq(reservations.zoneId, zone.id),
        gte(reservations.startsAt, from),
        lt(reservations.startsAt, to),
      ),
      now,
      500,
    ),
  ]);
  return {
    zone,
    day,
    window,
    closures: closures.filter((c) => c.start < span.end && span.start < c.end),
    reservations: rows,
  };
}
