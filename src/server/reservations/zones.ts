import "server-only";

import { and, asc, eq, gt, inArray, lt, or, sql } from "drizzle-orm";

import { STAFF_ROLES, WRITE_ROLES } from "@/config/roles";
import { lots, reservationClosures, reservations, reservationZoneHours, reservationZones } from "@/db/schema";
import type { ClosureInput, ZoneInput } from "@/lib/validation/reservations";

import { recordAudit } from "../audit";
import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { uniqueViolation, UserError } from "../errors";
import { assertRole } from "../session";
import { inTransaction } from "../transaction";

import { loadReservationPayment, openReservationRefund } from "./refunds";

import { bogotaInstant, type Interval, type ZoneHours, type ZoneRules } from "./schedule";

/**
 * Zonas comunes y cierres por mantenimiento (sección «Reservas»). Todo lo
 * decide la administración desde el panel: crear y cambiar es de `WRITE_ROLES`;
 * consejo y contador solo ven. El proyecto sale siempre de la sesión.
 *
 * Toda escritura que toca el horario de una zona (reservar, cerrar por
 * mantenimiento, terminar un cierre) bloquea antes la fila de la zona con
 * `FOR UPDATE`: así dos operaciones sobre la misma zona nunca se cruzan.
 */

type ZoneRow = typeof reservationZones.$inferSelect;

export type Zone = ZoneRules & {
  id: string;
  name: string;
  description: string;
  rules: string;
  hours: ZoneHours[];
};

const ZONE_ID = /^[0-9a-f-]{36}$/i;

const zoneColumns = {
  id: reservationZones.id,
  name: reservationZones.name,
  description: reservationZones.description,
  rules: reservationZones.rules,
  capacity: reservationZones.capacity,
  status: reservationZones.status,
  minDurationMinutes: reservationZones.minDurationMinutes,
  maxDurationMinutes: reservationZones.maxDurationMinutes,
  bufferMinutes: reservationZones.bufferMinutes,
  minAdvanceHours: reservationZones.minAdvanceHours,
  maxAdvanceDays: reservationZones.maxAdvanceDays,
  maxFuturePerLot: reservationZones.maxFuturePerLot,
  cancelHoursBefore: reservationZones.cancelHoursBefore,
  requiresApproval: reservationZones.requiresApproval,
  allowDelinquent: reservationZones.allowDelinquent,
  price: reservationZones.price,
};

async function hoursOf(db: Db, projectId: string, zoneIds: string[]): Promise<Map<string, ZoneHours[]>> {
  const map = new Map<string, ZoneHours[]>(zoneIds.map((id) => [id, []]));
  if (zoneIds.length === 0) return map;
  const rows = await db
    .select({
      zoneId: reservationZoneHours.zoneId,
      weekday: reservationZoneHours.weekday,
      opensMinute: reservationZoneHours.opensMinute,
      closesMinute: reservationZoneHours.closesMinute,
    })
    .from(reservationZoneHours)
    .where(and(eq(reservationZoneHours.projectId, projectId), inArray(reservationZoneHours.zoneId, zoneIds)))
    .orderBy(asc(reservationZoneHours.weekday));
  for (const { zoneId, ...h } of rows) map.get(zoneId)?.push(h);
  return map;
}

/** Zonas del proyecto con su horario. `onlyActive`: las que ve el portal. */
export async function loadZones(db: Db, projectId: string, { onlyActive = false } = {}): Promise<Zone[]> {
  const rows = await db
    .select(zoneColumns)
    .from(reservationZones)
    .where(and(eq(reservationZones.projectId, projectId), onlyActive ? eq(reservationZones.status, "active") : undefined))
    .orderBy(asc(reservationZones.name));
  const hours = await hoursOf(
    db,
    projectId,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({ ...r, hours: hours.get(r.id) ?? [] }));
}

/** Una zona del proyecto. Con `lock`, bloquea su fila hasta el fin de la transacción. Null si no es del proyecto. */
export async function loadZone(db: Db, projectId: string, zoneId: string, { lock = false } = {}): Promise<Zone | null> {
  if (!ZONE_ID.test(zoneId)) return null;
  const query = db
    .select(zoneColumns)
    .from(reservationZones)
    .where(and(eq(reservationZones.projectId, projectId), eq(reservationZones.id, zoneId)));
  const [row] = lock ? await query.for("update") : await query;
  if (!row) return null;
  const hours = await hoursOf(db, projectId, [row.id]);
  return { ...row, hours: hours.get(row.id) ?? [] };
}

export type Closure = Interval & { id: string; zoneId: string; reason: string; endedEarly: boolean };

/** Cierres de las zonas que aún no terminan (en curso o futuros), con su fin efectivo. */
/**
 * Cierres en curso o futuros. `lock`: lectura con bloqueo (lo último confirmado,
 * no la instantánea de la transacción), para quien ya tiene la zona bloqueada.
 */
export async function loadOpenClosures(
  db: Db,
  projectId: string,
  now: Date,
  zoneId?: string,
  options: { lock?: boolean } = {},
): Promise<Closure[]> {
  const end = sql<Date>`coalesce(${reservationClosures.endedEarlyAt}, ${reservationClosures.endsAt})`;
  const query = db
    .select({
      id: reservationClosures.id,
      zoneId: reservationClosures.zoneId,
      start: reservationClosures.startsAt,
      endsAt: reservationClosures.endsAt,
      endedEarlyAt: reservationClosures.endedEarlyAt,
      reason: reservationClosures.reason,
    })
    .from(reservationClosures)
    .where(
      and(
        eq(reservationClosures.projectId, projectId),
        zoneId ? eq(reservationClosures.zoneId, zoneId) : undefined,
        gt(end, now),
        // Uno terminado antes de empezar no cierra nada.
        gt(end, reservationClosures.startsAt),
      ),
    )
    .orderBy(asc(reservationClosures.startsAt));
  const rows = options.lock ? await query.for("update") : await query;
  return rows.map(({ endsAt, endedEarlyAt, ...r }) => ({ ...r, end: endedEarlyAt ?? endsAt, endedEarly: endedEarlyAt !== null }));
}

/** Panel: zonas, con su horario y sus cierres en curso o futuros. Todos los roles del panel. */
export async function listZonesForStaff(db: Db, session: ProjectSession, now: Date): Promise<(Zone & { closures: Closure[] })[]> {
  assertRole(session, STAFF_ROLES);
  const [zones, closures] = await Promise.all([loadZones(db, session.projectId), loadOpenClosures(db, session.projectId, now)]);
  return zones.map((z) => ({ ...z, closures: closures.filter((c) => c.zoneId === z.id) }));
}

/** Lo que queda en `audit_log` de una zona: sus condiciones (sin datos personales). */
function zoneSnapshot(zone: Omit<Zone, "id">): Record<string, unknown> {
  return { ...zone, hours: zone.hours.map((h) => ({ ...h })) };
}

function nameTaken(error: unknown): never {
  if (uniqueViolation(error) === "reservation_zones_project_name_unique") {
    throw new UserError("Ya hay una zona con ese nombre.", "name");
  }
  throw error;
}

async function writeHours(tx: Db, projectId: string, zoneId: string, hours: ZoneInput["hours"]) {
  await tx.delete(reservationZoneHours).where(and(eq(reservationZoneHours.projectId, projectId), eq(reservationZoneHours.zoneId, zoneId)));
  if (hours.length > 0) await tx.insert(reservationZoneHours).values(hours.map((h) => ({ ...h, projectId, zoneId })));
}

const zoneValues = (input: ZoneInput) => ({
  name: input.name,
  description: input.description,
  rules: input.rules,
  capacity: input.capacity,
  minDurationMinutes: input.minDurationMinutes,
  maxDurationMinutes: input.maxDurationMinutes,
  bufferMinutes: input.bufferMinutes,
  minAdvanceHours: input.minAdvanceHours,
  maxAdvanceDays: input.maxAdvanceDays,
  maxFuturePerLot: input.maxFuturePerLot,
  cancelHoursBefore: input.cancelHoursBefore,
  requiresApproval: input.requiresApproval,
  allowDelinquent: input.allowDelinquent,
  price: input.price,
});

/** Panel: crea una zona del proyecto de la sesión. */
export async function createZone(db: Db, session: ProjectSession, input: ZoneInput): Promise<{ id: string }> {
  assertRole(session, WRITE_ROLES);
  const zone = { id: crypto.randomUUID() };
  try {
    await inTransaction(db, async (tx) => {
      await tx.insert(reservationZones).values({ ...zone, ...zoneValues(input), projectId: session.projectId, createdBy: session.authUserId });
      await writeHours(tx, session.projectId, zone.id, input.hours);
      await recordAudit(tx, { authUserId: session.authUserId }, {
        projectId: session.projectId,
        action: "reservation_zone.created",
        entityType: "reservation_zone",
        entityId: zone.id,
        after: zoneSnapshot({ ...input, status: "active" }),
      });
    });
  } catch (error) {
    nameTaken(error);
  }
  return zone;
}

/**
 * Panel: cambia las condiciones de una zona. Las reservas ya hechas no cambian:
 * guardan el tiempo libre y el plazo de cancelación con que se crearon.
 */
export async function updateZone(db: Db, session: ProjectSession, zoneId: string, input: ZoneInput): Promise<void> {
  assertRole(session, WRITE_ROLES);
  try {
    await inTransaction(db, async (tx) => {
      const before = await loadZone(tx, session.projectId, zoneId, { lock: true });
      if (!before) throw new UserError("La zona no existe.");
      await tx
        .update(reservationZones)
        .set({ ...zoneValues(input), updatedAt: sql`utc_timestamp(3)` })
        .where(and(eq(reservationZones.projectId, session.projectId), eq(reservationZones.id, zoneId)));
      await writeHours(tx, session.projectId, zoneId, input.hours);
      await recordAudit(tx, { authUserId: session.authUserId }, {
        projectId: session.projectId,
        action: "reservation_zone.updated",
        entityType: "reservation_zone",
        entityId: zoneId,
        before: zoneSnapshot({ ...zoneValues(before), hours: before.hours, status: before.status }),
        after: zoneSnapshot({ ...input, status: before.status }),
      });
    });
  } catch (error) {
    nameTaken(error);
  }
}

/** Panel: activa o desactiva una zona. Una inactiva no aparece en el portal; sus reservas siguen como están. */
export async function setZoneStatus(db: Db, session: ProjectSession, zoneId: string, status: ZoneRow["status"]): Promise<void> {
  assertRole(session, WRITE_ROLES);
  await inTransaction(db, async (tx) => {
    const zone = await loadZone(tx, session.projectId, zoneId, { lock: true });
    if (!zone) throw new UserError("La zona no existe.");
    if (zone.status === status) return;
    await tx
      .update(reservationZones)
      .set({ status, updatedAt: sql`utc_timestamp(3)` })
      .where(and(eq(reservationZones.projectId, session.projectId), eq(reservationZones.id, zoneId)));
    await recordAudit(tx, { authUserId: session.authUserId }, {
      projectId: session.projectId,
      action: status === "active" ? "reservation_zone.activated" : "reservation_zone.deactivated",
      entityType: "reservation_zone",
      entityId: zoneId,
      before: { status: zone.status },
      after: { status },
    });
  });
}

/** Reserva que se cruza con un cierre por mantenimiento (para pedir confirmación). Sin datos del residente. */
export type ClosureConflict = {
  id: string;
  lotId: string;
  start: Date;
  end: Date;
  status: "pending" | "awaiting_payment" | "confirmed";
  blockNumber: string;
  lotNumber: string;
  /** El pago que confirmó la reserva: al cancelarla se devuelve completo. */
  paymentId: string | null;
  /** Lo que se devolverá al cancelarla (0 si no está pagada). */
  refund: number;
};

/**
 * Ocupa el horario: confirmada, pendiente cuyo inicio aún no llega o apartada
 * mientras corre su plazo para pagar (`hold_until`). Sin tarea en segundo plano.
 */
export const occupyingAt = (now: Date) =>
  or(
    eq(reservations.status, "confirmed"),
    and(eq(reservations.status, "pending"), gt(reservations.startsAt, now)),
    and(eq(reservations.status, "awaiting_payment"), gt(reservations.holdUntil, now)),
  );

function closureInterval(input: ClosureInput): Interval {
  const start = bogotaInstant(input.startsAt.day, input.startsAt.minute);
  const end = bogotaInstant(input.endsAt.day, input.endsAt.minute);
  if (end <= start) throw new UserError("El fin del cierre debe ser posterior al inicio.", "endsAt");
  return { start, end };
}

/** Reservas que ocupan la zona en ese tramo: confirmadas, pendientes cuyo inicio aún no llega o apartadas. */
async function conflictsFor(db: Db, projectId: string, zoneId: string, range: Interval, now: Date): Promise<ClosureConflict[]> {
  const rows = await db
    .select({
      id: reservations.id,
      lotId: reservations.lotId,
      start: reservations.startsAt,
      end: reservations.endsAt,
      status: reservations.status,
      blockNumber: lots.blockNumber,
      lotNumber: lots.lotNumber,
      paymentId: reservations.paymentId,
      price: reservations.price,
    })
    .from(reservations)
    .innerJoin(lots, and(eq(lots.projectId, reservations.projectId), eq(lots.id, reservations.lotId)))
    .where(
      and(
        eq(reservations.projectId, projectId),
        eq(reservations.zoneId, zoneId),
        lt(reservations.startsAt, range.end),
        gt(reservations.endsAt, range.start),
        occupyingAt(now),
      ),
    )
    .orderBy(asc(reservations.startsAt));
  return rows.map(({ price, ...r }) => ({
    ...r,
    status: r.status === "confirmed" || r.status === "awaiting_payment" ? r.status : "pending",
    refund: r.status === "confirmed" && r.paymentId !== null ? price : 0,
  }));
}

/** Panel: reservas que cancelaría el cierre (y lo que se devolvería), para enumerarlas y pedir confirmación. */
export async function reviewClosure(db: Db, session: ProjectSession, input: ClosureInput, now: Date): Promise<ClosureConflict[]> {
  assertRole(session, WRITE_ROLES);
  const range = closureInterval(input);
  const zone = await loadZone(db, session.projectId, input.zoneId);
  if (!zone) throw new UserError("La zona no existe.");
  return conflictsFor(db, session.projectId, input.zoneId, range, now);
}

/**
 * Panel: cierra la zona por mantenimiento. Si se cruza con reservas, las
 * cancela con el mismo motivo en la misma transacción, pero solo si son
 * exactamente las que la administración confirmó (`confirmedIds`): si entre la
 * revisión y la confirmación cambió algo, pide revisar de nuevo. Cada reserva
 * pagada que cancela deja su devolución pendiente por el total, con su alerta.
 */
export async function createClosure(
  db: Db,
  session: ProjectSession,
  input: ClosureInput,
  confirmedIds: readonly string[],
  now: Date,
): Promise<{ id: string; cancelled: number; refunds: number; refundTotal: number }> {
  assertRole(session, WRITE_ROLES);
  const range = closureInterval(input);
  if (range.end <= now) throw new UserError("El cierre ya terminó: revisa las fechas.", "endsAt");
  return inTransaction(db, async (tx) => {
    const zone = await loadZone(tx, session.projectId, input.zoneId, { lock: true });
    if (!zone) throw new UserError("La zona no existe.");
    const conflicts = await conflictsFor(tx, session.projectId, input.zoneId, range, now);
    const confirmed = new Set(confirmedIds);
    if (conflicts.length !== confirmed.size || conflicts.some((c) => !confirmed.has(c.id))) {
      throw new UserError("Las reservas de ese horario cambiaron. Revisa de nuevo antes de cerrar la zona.");
    }
    const closure = { id: crypto.randomUUID() };
    await tx.insert(reservationClosures).values({
      ...closure,
      projectId: session.projectId,
      zoneId: input.zoneId,
      startsAt: range.start,
      endsAt: range.end,
      reason: input.reason,
      createdBy: session.authUserId,
    });
    if (conflicts.length > 0) {
      await tx
        .update(reservations)
        .set({
          status: "cancelled",
          statusReason: input.reason,
          statusChangedAt: now,
          // Un solo autor del cambio: la pagada la había confirmado el sistema.
          statusChangedByUserId: session.authUserId,
          statusChangedByResidentId: null,
          statusChangedBySystem: false,
          holdUntil: null,
          closureId: closure.id,
        })
        .where(and(eq(reservations.projectId, session.projectId), inArray(reservations.id, conflicts.map((c) => c.id))));
    }
    const actor = { authUserId: session.authUserId };
    let refundTotal = 0;
    const paid = conflicts.filter((c) => c.paymentId !== null && c.refund > 0);
    for (const c of paid) {
      const payment = await loadReservationPayment(tx, session.projectId, c.paymentId ?? "");
      const scope = { projectId: session.projectId, lotId: c.lotId, reservationId: c.id };
      const refund = await openReservationRefund(tx, actor, scope, payment, "maintenance");
      refundTotal += refund?.amount ?? 0;
    }
    // Sin el motivo (texto libre): queda en el cierre y en cada reserva.
    await recordAudit(
      tx,
      { authUserId: session.authUserId },
      {
        projectId: session.projectId,
        action: "reservation_closure.created",
        entityType: "reservation_closure",
        entityId: closure.id,
        after: { zoneId: input.zoneId, startsAt: range.start.toISOString(), endsAt: range.end.toISOString(), cancelledReservations: conflicts.map((c) => c.id) },
      },
      ...conflicts.map((c) => ({
        projectId: session.projectId,
        action: "reservation.cancelled",
        entityType: "reservation" as const,
        entityId: c.id,
        before: { status: c.status },
        after: { status: "cancelled", by: "closure", closureId: closure.id },
      })),
    );
    return { ...closure, cancelled: conflicts.length, refunds: paid.length, refundTotal };
  });
}

/** Panel: termina antes un cierre (en curso o futuro). Desde ahora la zona vuelve a estar disponible. */
export async function endClosureEarly(db: Db, session: ProjectSession, closureId: string, now: Date): Promise<void> {
  assertRole(session, WRITE_ROLES);
  if (!ZONE_ID.test(closureId)) throw new UserError("El cierre no existe.");
  await inTransaction(db, async (tx) => {
    const [found] = await tx
      .select({ zoneId: reservationClosures.zoneId })
      .from(reservationClosures)
      .where(and(eq(reservationClosures.projectId, session.projectId), eq(reservationClosures.id, closureId)));
    if (!found) throw new UserError("El cierre no existe.");
    // Mismo bloqueo que al reservar: primero la zona.
    await loadZone(tx, session.projectId, found.zoneId, { lock: true });
    const [closure] = await tx
      .select({ startsAt: reservationClosures.startsAt, endsAt: reservationClosures.endsAt, endedEarlyAt: reservationClosures.endedEarlyAt })
      .from(reservationClosures)
      .where(and(eq(reservationClosures.projectId, session.projectId), eq(reservationClosures.id, closureId)))
      .for("update");
    if (!closure || closure.endedEarlyAt !== null || closure.endsAt <= now) throw new UserError("Ese cierre ya terminó.");
    // Un cierre que aún no empieza queda sin duración: no cierra nada.
    const endedAt = closure.startsAt > now ? closure.startsAt : now;
    await tx
      .update(reservationClosures)
      .set({ endedEarlyAt: endedAt, endedBy: session.authUserId })
      .where(and(eq(reservationClosures.projectId, session.projectId), eq(reservationClosures.id, closureId)));
    await recordAudit(tx, { authUserId: session.authUserId }, {
      projectId: session.projectId,
      action: "reservation_closure.ended_early",
      entityType: "reservation_closure",
      entityId: closureId,
      before: { endsAt: closure.endsAt.toISOString() },
      after: { endsAt: endedAt.toISOString() },
    });
  });
}
