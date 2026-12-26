import "server-only";

import { and, asc, count, desc, eq, gt, gte, isNull, lt, or } from "drizzle-orm";

import type { ReservationDisplayStatus } from "@/config/reservations";
import { STAFF_ROLES, WRITE_ROLES } from "@/config/roles";
import { lotResidents, lots, reservations, residents } from "@/db/schema";
import type { ReservationRequestInput } from "@/lib/validation/reservations";

import { type AuditActor, recordAudit } from "../audit";
import type { ResidentSession } from "../auth/resident-session";
import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { UserError } from "../errors";
import type { FeeBalance } from "../payments/balance";
import { alertMissingParameter, BALANCE_UNAVAILABLE, BalanceUnavailableError, computeLotBalance } from "../payments/lot-fees";
import { assertRole } from "../session";
import { inTransaction } from "../transaction";

import {
  addDays,
  bogotaDay,
  bogotaInstant,
  cancelDeadline,
  dayOptions,
  freeIntervals,
  type Interval,
  isExpiredPending,
  type Occupied,
  openingWindow,
  PAID_ZONE_MESSAGE,
  reservationProblem,
  ZONE_UNAVAILABLE,
} from "./schedule";
import { type Closure, loadOpenClosures, loadZone, loadZones, type Zone } from "./zones";

/**
 * Reservas de las zonas comunes (sección «Reservas», fase 1: sin cobros).
 *
 * - Proyecto, lote y residente salen siempre de la sesión.
 * - El servidor comprueba todas las condiciones al reservar con la fila de la
 *   zona bloqueada (`FOR UPDATE`): dos reservas del mismo horario no entran las dos.
 * - Una pendiente ocupa el horario hasta su hora de inicio; si llega sin
 *   aprobarse deja de contar y se muestra como vencida (sin tarea en segundo plano).
 * - Un residente nunca ve quién hizo una reserva ajena: solo «Ocupado».
 * - En `audit_log`, solo identificadores, fechas y estados: sin nombres ni motivos.
 */

/** Lo que ve el residente cuando su lote está en mora y la zona no lo permite. */
export const ARREARS_MESSAGE = "Tu lote tiene cuotas en mora: esta zona no se puede reservar hasta que te pongas al día.";

const RESERVATION_ID = /^[0-9a-f-]{36}$/i;
const MINUTE = 60_000;

/** «En mora»: alguna cuota o multa tiene saldo pendiente y ya pasó su `graceUntil`. Función pura. */
export function lotInArrears(fees: readonly Pick<FeeBalance, "capital" | "interest" | "graceUntil">[], today: string): boolean {
  return fees.some((f) => f.capital + f.interest > 0 && f.graceUntil < today);
}

export function displayStatus(status: string, start: Date, now: Date): ReservationDisplayStatus {
  if (isExpiredPending(status, start, now)) return "expired";
  return status as ReservationDisplayStatus;
}

/** Ocupa el horario: confirmada, o pendiente cuyo inicio aún no llega. */
const occupying = (now: Date) =>
  or(eq(reservations.status, "confirmed"), and(eq(reservations.status, "pending"), gt(reservations.startsAt, now)));

/** Reservas de la zona que ocupan algo cerca de `range` (el tiempo libre llega a un día como mucho). */
async function loadOccupied(db: Db, projectId: string, zoneId: string, range: Interval, now: Date): Promise<Occupied[]> {
  return db
    .select({ start: reservations.startsAt, end: reservations.endsAt, bufferMinutes: reservations.bufferMinutes })
    .from(reservations)
    .where(
      and(
        eq(reservations.projectId, projectId),
        eq(reservations.zoneId, zoneId),
        lt(reservations.startsAt, new Date(range.end.getTime() + 2 * 1440 * MINUTE)),
        gt(reservations.endsAt, new Date(range.start.getTime() - 2 * 1440 * MINUTE)),
        occupying(now),
      ),
    );
}

/** Falla si la zona no admite lotes en mora y el lote lo está. Sin IBC, mensaje genérico y alerta. */
async function assertNotInArrears(db: Db, scope: { projectId: string; lotId: string }, today: string): Promise<void> {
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
async function residentOnLot(db: Db, session: ResidentSession): Promise<boolean> {
  const [link] = await db
    .select({ id: residents.id })
    .from(lotResidents)
    .innerJoin(residents, and(eq(residents.projectId, lotResidents.projectId), eq(residents.id, lotResidents.residentId)))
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
export const RESERVATION_UNAVAILABLE = "No pudimos registrar la reserva. Comunícate con la administración.";

/** Portal: reserva una zona para el lote y el residente de la sesión. */
export async function createReservation(
  db: Db,
  session: ResidentSession,
  input: ReservationRequestInput,
  now: Date,
): Promise<{ id: string; status: "pending" | "confirmed" }> {
  assertRole(session, ["residente"]);
  const scope = { projectId: session.projectId, lotId: session.lotId };
  const preview = await loadZone(db, session.projectId, input.zoneId);
  if (!preview || preview.status !== "active") throw new UserError(ZONE_UNAVAILABLE);
  if (preview.price > 0) throw new UserError(PAID_ZONE_MESSAGE);
  // El saldo se calcula fuera de la transacción: la alerta de IBC faltante va en la suya.
  if (!preview.allowDelinquent) await assertNotInArrears(db, scope, bogotaDay(now));

  const start = bogotaInstant(input.day, input.start);
  const end = new Date(start.getTime() + input.durationMinutes * MINUTE);
  return inTransaction(db, async (tx) => {
    const zone = await loadZone(tx, session.projectId, input.zoneId, { lock: true });
    if (!zone) throw new UserError(ZONE_UNAVAILABLE);
    if (!zone.allowDelinquent && preview.allowDelinquent) throw new UserError("Las condiciones de la zona cambiaron. Intenta de nuevo.");
    if (!(await residentOnLot(tx, session))) throw new UserError(RESERVATION_UNAVAILABLE);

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
      { zone, hours: zone.hours, now, occupied, closures, lotFutureCount: future?.n ?? 0 },
    );
    if (problem) throw new UserError(problem);

    const reservation = { id: crypto.randomUUID(), status: zone.requiresApproval ? ("pending" as const) : ("confirmed" as const) };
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
    });
    await recordAudit(tx, { role: "residente", residentId: session.residentId }, {
      projectId: session.projectId,
      action: "reservation.created",
      entityType: "reservation",
      entityId: reservation.id,
      after: { zoneId: zone.id, lotId: session.lotId, startsAt: start.toISOString(), endsAt: end.toISOString(), attendees: input.attendees, status: reservation.status },
    });
    return reservation;
  });
}

type StoredReservation = {
  id: string;
  zoneId: string;
  lotId: string;
  residentId: string;
  start: Date;
  end: Date;
  status: "pending" | "confirmed" | "rejected" | "cancelled";
  cancelUntil: Date;
};

/** Bloquea la zona y luego la reserva (el mismo orden que al reservar y al cerrar). Null si no es del proyecto. */
async function lockReservation(tx: Db, projectId: string, reservationId: string): Promise<StoredReservation | null> {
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
  };
  const where = and(eq(reservations.projectId, projectId), eq(reservations.id, reservationId));
  const [found] = await tx.select({ zoneId: reservations.zoneId }).from(reservations).where(where);
  if (!found) return null;
  await loadZone(tx, projectId, found.zoneId, { lock: true });
  const [row] = await tx.select(columns).from(reservations).where(where).for("update");
  return row ?? null;
}

async function changeStatus(
  tx: Db,
  actor: AuditActor,
  projectId: string,
  reservation: StoredReservation,
  status: "confirmed" | "rejected" | "cancelled",
  reason: string | null,
  now: Date,
  action: string,
) {
  await tx
    .update(reservations)
    .set({
      status,
      statusReason: reason,
      statusChangedAt: now,
      ...("authUserId" in actor ? { statusChangedByUserId: actor.authUserId } : { statusChangedByResidentId: actor.residentId }),
    })
    .where(and(eq(reservations.projectId, projectId), eq(reservations.id, reservation.id)));
  await recordAudit(tx, actor, {
    projectId,
    action,
    entityType: "reservation",
    entityId: reservation.id,
    before: { status: reservation.status },
    after: { status, reasonGiven: reason !== null },
  });
}

/** Portal: el residente cancela su reserva, dentro del plazo que regía al reservar. */
export async function cancelOwnReservation(db: Db, session: ResidentSession, reservationId: string, now: Date): Promise<void> {
  assertRole(session, ["residente"]);
  await inTransaction(db, async (tx) => {
    const reservation = await lockReservation(tx, session.projectId, reservationId);
    // Una reserva de otro lote no se distingue de una que no existe.
    if (!reservation || reservation.lotId !== session.lotId || reservation.residentId !== session.residentId) {
      throw new UserError("La reserva no existe.");
    }
    if ((reservation.status !== "pending" && reservation.status !== "confirmed") || reservation.start <= now) {
      throw new UserError("Esta reserva ya no se puede cancelar.");
    }
    if (now > reservation.cancelUntil) {
      throw new UserError("Ya pasó el plazo para cancelar esta reserva. Comunícate con la administración.");
    }
    await changeStatus(tx, { role: "residente", residentId: session.residentId }, session.projectId, reservation, "cancelled", null, now, "reservation.cancelled");
  });
}

export type StaffDecision = "approve" | "reject" | "cancel";

/** Panel: aprueba o rechaza una pendiente, o cancela una que aún no termina. Rechazar y cancelar exigen motivo. */
export async function decideReservation(
  db: Db,
  session: ProjectSession,
  reservationId: string,
  decision: StaffDecision,
  reason: string | null,
  now: Date,
): Promise<void> {
  assertRole(session, WRITE_ROLES);
  if (decision !== "approve" && !reason) throw new UserError("Escribe el motivo; lo verá el residente.", "reason");
  await inTransaction(db, async (tx) => {
    const reservation = await lockReservation(tx, session.projectId, reservationId);
    if (!reservation) throw new UserError("La reserva no existe.");
    const actor = { authUserId: session.authUserId };
    const pendingOpen = reservation.status === "pending" && reservation.start > now;
    if (decision === "approve" || decision === "reject") {
      if (reservation.status === "pending" && !pendingOpen) throw new UserError("La reserva venció sin aprobarse: ya no se puede aprobar ni rechazar.");
      if (!pendingOpen) throw new UserError("La reserva ya no está pendiente.");
      if (decision === "approve") await changeStatus(tx, actor, session.projectId, reservation, "confirmed", null, now, "reservation.approved");
      else await changeStatus(tx, actor, session.projectId, reservation, "rejected", reason, now, "reservation.rejected");
      return;
    }
    if (!(pendingOpen || reservation.status === "confirmed") || reservation.end <= now) {
      throw new UserError("Esta reserva ya no se puede cancelar.");
    }
    await changeStatus(tx, actor, session.projectId, reservation, "cancelled", reason, now, "reservation.cancelled");
  });
}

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
};

/** Bloque del día que ve el residente: «Ocupado» (sin quién) o cerrado por mantenimiento (con su motivo). */
export type BusyBlock = { start: Date; end: Date } & ({ kind: "reserved" } | { kind: "closure"; reason: string });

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
async function availabilityOf(db: Db, projectId: string, zone: Zone, day: string, closures: readonly Closure[], now: Date): Promise<DayAvailability> {
  const window = openingWindow(day, zone.hours);
  const range = window ?? { start: bogotaInstant(day, 0), end: bogotaInstant(addDays(day, 1), 0) };
  const occupied = await loadOccupied(db, projectId, zone.id, range, now);
  const overlapping = (b: Interval) => b.start < range.end && range.start < b.end;
  const busy: BusyBlock[] = [
    ...occupied.filter(overlapping).map((o) => ({ start: o.start, end: o.end, kind: "reserved" as const })),
    ...closures.filter(overlapping).map((c) => ({ start: c.start, end: c.end, kind: "closure" as const, reason: c.reason })),
  ].sort((a, b) => a.start.getTime() - b.start.getTime());
  return {
    zoneId: zone.id,
    day,
    window,
    busy,
    free: window ? freeIntervals(window, busy) : [],
    options: dayOptions(day, { zone, hours: zone.hours, now, occupied, closures }),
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
      })
      .from(reservations)
      .where(
        and(
          eq(reservations.projectId, session.projectId),
          eq(reservations.lotId, session.lotId),
          eq(reservations.residentId, session.residentId),
          gte(reservations.endsAt, new Date(now.getTime() - 30 * 1440 * MINUTE)),
        ),
      )
      .orderBy(desc(reservations.startsAt))
      .limit(50),
  ]);
  const zoneNames = new Map((await loadZones(db, session.projectId)).map((z) => [z.id, z.name]));
  const withClosures = zones.map((z) => ({ ...z, closures: closures.filter((c) => c.zoneId === z.id) }));
  const selected = withClosures.find((z) => z.id === selection.zoneId);
  const day = selection.day ?? bogotaDay(now);
  return {
    zones: withClosures,
    availability: selected ? await availabilityOf(db, session.projectId, selected, day, selected.closures, now) : null,
    mine: mineRows.map((r) => {
      const status = displayStatus(r.status, r.start, now);
      return {
        id: r.id,
        zoneName: zoneNames.get(r.zoneId) ?? "Zona",
        start: r.start,
        end: r.end,
        attendees: r.attendees,
        status,
        reason: r.reason,
        cancelUntil: r.cancelUntil,
        canCancel: (status === "pending" || status === "confirmed") && r.start > now && now <= r.cancelUntil,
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
};

async function staffRows(db: Db, projectId: string, where: ReturnType<typeof and>, now: Date, limit: number): Promise<StaffReservation[]> {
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
    })
    .from(reservations)
    .innerJoin(lots, and(eq(lots.projectId, reservations.projectId), eq(lots.id, reservations.lotId)))
    .innerJoin(residents, and(eq(residents.projectId, reservations.projectId), eq(residents.id, reservations.residentId)))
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
  const zoneNames = new Map((await loadZones(db, projectId)).map((z) => [z.id, z.name]));
  return rows.map(({ residentDeletedAt, linkedLot, ...r }) => {
    const status = displayStatus(r.status, r.start, now);
    return {
      ...r,
      zoneName: zoneNames.get(r.zoneId) ?? "Zona",
      status,
      residentLeft: linkedLot === null || residentDeletedAt !== null,
      canDecide: status === "pending",
      canCancel: (status === "pending" || status === "confirmed") && r.end > now,
    };
  });
}

/** Panel: reservas que aún no terminan y ocupan el horario (pendientes y confirmadas), de todas las zonas. */
export async function listUpcomingForStaff(db: Db, session: ProjectSession, now: Date): Promise<StaffReservation[]> {
  assertRole(session, STAFF_ROLES);
  return staffRows(db, session.projectId, and(gt(reservations.endsAt, now), occupying(now)), now, 200);
}

export type StaffAgenda = {
  zone: Zone;
  day: string;
  window: Interval | null;
  closures: Closure[];
  reservations: StaffReservation[];
};

/** Panel: agenda de una zona en un día (Bogotá): su horario, sus cierres y todas sus reservas que empiezan ese día. */
export async function getStaffAgenda(db: Db, session: ProjectSession, zoneId: string, day: string, now: Date): Promise<StaffAgenda | null> {
  assertRole(session, STAFF_ROLES);
  const zone = await loadZone(db, session.projectId, zoneId);
  if (!zone) return null;
  const from = bogotaInstant(day, 0);
  const to = bogotaInstant(addDays(day, 1), 0);
  const window = openingWindow(day, zone.hours);
  const span = { start: from, end: window && window.end > to ? window.end : to };
  const [closures, rows] = await Promise.all([
    loadOpenClosures(db, session.projectId, new Date(Math.min(now.getTime(), from.getTime())), zone.id),
    staffRows(
      db,
      session.projectId,
      and(eq(reservations.zoneId, zone.id), gte(reservations.startsAt, from), lt(reservations.startsAt, to)),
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
