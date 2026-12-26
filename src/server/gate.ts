import "server-only";

import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, like, lt, lte, ne, or, type SQL, sql } from "drizzle-orm";

import {
  GATE_ANNOUNCEMENT_MAX_ADVANCE_DAYS,
  GATE_MAX_ACTIVE_ANNOUNCEMENTS,
  GATE_PORTAL_LIST_LIMIT,
  GATE_PORTERO_HISTORY_DAYS,
  type GateAnnouncementStatus,
  type GateAuthorizer,
  type GatePackageStatus,
  type GateVisitKind,
  type GateVisitOutcome,
  type GateVisitStatus,
} from "@/config/gate";
import { PAGE_SIZE } from "@/config/lots";
import { hasRole, PORTERIA_READ_ROLES, PORTERIA_WRITE_ROLES } from "@/config/roles";
import { gateAnnouncements, gatePackages, gateVisits, lotResidents, lots, residents } from "@/db/schema";
import { toBogotaDay } from "@/lib/dates";
import {
  addDays,
  type GateAnnouncementInput,
  type GateDenialInput,
  type GateHistoryFilters,
  type GatePackageInput,
  type GateWalkInInput,
  parseGateQuery,
} from "@/lib/validation/gate";

import { type AuditActor, type AuditEntry, recordAudit, recordSystemAudit } from "./audit";
import type { ResidentSession } from "./auth/resident-session";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { uniqueViolation, UserError } from "./errors";
import { naturalOrder } from "./lot-order";
import { assertRole } from "./session";
import { inTransaction } from "./transaction";

/**
 * Portería (panel) y «Visitas y paquetes» (portal).
 *
 * - Proyecto, usuario, lote y residente salen de la sesión. El lote que elige el
 *   portero se comprueba contra el proyecto de la sesión.
 * - Superadmin, admin y portero registran; consejo solo lee y nunca recibe el
 *   teléfono del residente; el contador no entra.
 * - El portero ve de cada residente solo su nombre y su teléfono, y el teléfono
 *   solo va con el lote de una visita, un paquete o una búsqueda de ese momento:
 *   nunca en una lista de todos los residentes ni en el historial. Nunca se leen
 *   el correo, la cédula, el saldo ni los pagos.
 * - Un anuncio está vigente si no se canceló, su última fecha no pasó y el
 *   residente que lo hizo sigue en el lote desde antes de crearlo (si dejó el
 *   lote o se dio de baja, deja de estarlo en ese momento; si vuelve, sus
 *   anuncios anteriores no reviven). Se calcula al consultar.
 * - El residente solo ve lo de su lote desde que es su residente
 *   (`lot_residents.created_at`).
 * - La hora la pone el servidor. Nada se edita ni se borra: las visitas se anulan
 *   con un motivo; la salida, la entrega y la devolución se registran una vez.
 * - `audit_log`: solo identificadores, tipo y estados; nunca nombres, teléfonos,
 *   placas, descripciones ni motivos. Los errores tampoco los llevan.
 */

/** Lo que ve el residente o el portero si el registro no es suyo, no existe o es de otro proyecto. */
export const GATE_NOT_FOUND = "El registro no existe.";
const RESIDENT_UNAVAILABLE = "Las visitas y paquetes no están disponibles en este momento. Comunícate con la administración.";

const residentActor = (session: ResidentSession): AuditActor => ({ role: "residente", residentId: session.residentId });
const staffActor = (session: ProjectSession): AuditActor => ({ authUserId: session.authUserId });

const isUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Inicio del día `day` de Bogotá en UTC (Colombia no tiene horario de verano: UTC−5). */
export function bogotaDayStart(day: string): Date {
  return new Date(`${day}T05:00:00.000Z`);
}

/** Estado de una visita, de sus fechas. */
export function visitStatus(v: { outcome: GateVisitOutcome; exitedAt: Date | null; voidedAt: Date | null }): GateVisitStatus {
  if (v.voidedAt) return "voided";
  if (v.outcome === "denied") return "denied";
  return v.exitedAt ? "left" : "inside";
}

/** Estado de un anuncio, como lo ve el residente. */
export type AnnouncementView = "scheduled" | "in_force" | "ended" | "cancelled";

export function announcementView(a: { status: GateAnnouncementStatus; startsOn: string; endsOn: string }, today: string): AnnouncementView {
  if (a.status === "cancelled") return "cancelled";
  if (a.endsOn < today) return "ended";
  return a.startsOn > today ? "scheduled" : "in_force";
}

/**
 * El residente que hizo el anuncio sigue en el lote desde antes de crearlo y no
 * se ha dado de baja. Columnas escritas con su tabla: en una subconsulta
 * correlacionada Drizzle las dejaría sin calificar.
 */
const announcerHoldsLot = sql`exists (
  select 1 from lot_residents lr
  join residents r on r.project_id = lr.project_id and r.id = lr.resident_id
  where lr.project_id = gate_announcements.project_id
    and lr.lot_id = gate_announcements.lot_id
    and lr.resident_id = gate_announcements.resident_id
    and lr.created_at <= gate_announcements.created_at
    and r.deleted_at is null)`;

/** Vigente el día `today`: activo, dentro de su rango y con el residente aún en el lote. */
const inForceOn = (today: string) =>
  and(eq(gateAnnouncements.status, "active"), lte(gateAnnouncements.startsOn, today), gte(gateAnnouncements.endsOn, today), announcerHoldsLot);

// ——— Portal ———

/** Desde cuándo el residente de la sesión es el del lote (null si ya no lo es o se dio de baja). */
async function residentSince(db: Db, session: ResidentSession): Promise<Date | null> {
  const [row] = await db
    .select({ since: lotResidents.createdAt })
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
  return row?.since ?? null;
}

/** Bloquea al residente: sus anuncios vigentes se cuentan sin carreras. */
async function lockResident(tx: Db, session: ResidentSession): Promise<void> {
  await tx
    .select({ id: residents.id })
    .from(residents)
    .where(and(eq(residents.projectId, session.projectId), eq(residents.id, session.residentId)))
    .for("update");
}

/** Anuncios del residente y el lote de la sesión que aún no terminan ni se cancelaron. */
const ownOpenAnnouncements = (session: ResidentSession, today: string) =>
  and(
    eq(gateAnnouncements.projectId, session.projectId),
    eq(gateAnnouncements.lotId, session.lotId),
    eq(gateAnnouncements.residentId, session.residentId),
    eq(gateAnnouncements.status, "active"),
    gte(gateAnnouncements.endsOn, today),
  );

/**
 * Portal: anuncia una visita para el lote de la sesión. Desde hoy y hasta 60
 * días después (Bogotá), con un rango de hasta 30 días (Zod) y máximo 20
 * anuncios vigentes o programados a la vez.
 */
export async function createGateAnnouncement(
  db: Db,
  session: ResidentSession,
  input: GateAnnouncementInput,
  now: Date = new Date(),
): Promise<{ id: string }> {
  assertRole(session, ["residente"]);
  const today = toBogotaDay(now);
  if (input.startsOn < today) throw new UserError("La fecha ya pasó: elige hoy o una fecha futura.", "startsOn");
  if (input.startsOn > addDays(today, GATE_ANNOUNCEMENT_MAX_ADVANCE_DAYS)) {
    throw new UserError(`Puedes anunciar con máximo ${GATE_ANNOUNCEMENT_MAX_ADVANCE_DAYS} días de antelación.`, "startsOn");
  }
  return inTransaction(db, async (tx) => {
    await lockResident(tx, session);
    if (!(await residentSince(tx, session))) throw new UserError(RESIDENT_UNAVAILABLE);
    const [open] = await tx.select({ total: count() }).from(gateAnnouncements).where(ownOpenAnnouncements(session, today));
    if ((open?.total ?? 0) >= GATE_MAX_ACTIVE_ANNOUNCEMENTS) {
      throw new UserError(`Puedes tener máximo ${GATE_MAX_ACTIVE_ANNOUNCEMENTS} anuncios vigentes. Cancela alguno para anunciar otro.`);
    }
    const id = crypto.randomUUID();
    await tx.insert(gateAnnouncements).values({
      id,
      projectId: session.projectId,
      lotId: session.lotId,
      residentId: session.residentId,
      kind: input.kind,
      visitorName: input.visitorName,
      plate: input.plate,
      startsOn: input.startsOn,
      endsOn: input.endsOn,
      createdAt: now,
    });
    await recordAudit(tx, residentActor(session), {
      projectId: session.projectId,
      action: "gate_announcement.created",
      entityType: "gate_announcement",
      entityId: id,
      after: { kind: input.kind, status: "active", lotId: session.lotId, residentId: session.residentId },
    });
    return { id };
  });
}

/** Portal: cancela un anuncio propio mientras siga vigente o programado. No toca las entradas ya registradas. */
export async function cancelGateAnnouncement(db: Db, session: ResidentSession, announcementId: string, now: Date = new Date()): Promise<void> {
  assertRole(session, ["residente"]);
  if (!isUuid(announcementId)) throw new UserError(GATE_NOT_FOUND);
  const today = toBogotaDay(now);
  await inTransaction(db, async (tx) => {
    const since = await residentSince(tx, session);
    if (!since) throw new UserError(GATE_NOT_FOUND);
    const [row] = await tx
      .select({ id: gateAnnouncements.id, createdAt: gateAnnouncements.createdAt })
      .from(gateAnnouncements)
      .where(and(ownOpenAnnouncements(session, today), eq(gateAnnouncements.id, announcementId)))
      .for("update");
    if (!row || row.createdAt < since) throw new UserError("El anuncio ya no está vigente.");
    await tx
      .update(gateAnnouncements)
      .set({ status: "cancelled", cancelledAt: now })
      .where(and(eq(gateAnnouncements.projectId, session.projectId), eq(gateAnnouncements.id, row.id)));
    await recordAudit(tx, residentActor(session), {
      projectId: session.projectId,
      action: "gate_announcement.cancelled",
      entityType: "gate_announcement",
      entityId: row.id,
      before: { status: "active" },
      after: { status: "cancelled" },
    });
  });
}

export type ResidentAnnouncement = {
  id: string;
  kind: GateVisitKind;
  visitorName: string | null;
  plate: string | null;
  startsOn: string;
  endsOn: string;
  view: AnnouncementView;
  createdAt: Date;
};

export type ResidentVisit = {
  id: string;
  kind: GateVisitKind;
  visitorName: string | null;
  plate: string | null;
  announced: boolean;
  status: GateVisitStatus;
  recordedAt: Date;
  exitedAt: Date | null;
};

export type ResidentPackage = {
  id: string;
  description: string | null;
  carrier: string | null;
  status: GatePackageStatus;
  receivedAt: Date;
  closedAt: Date | null;
  recipientName: string | null;
};

export type ResidentGateView = {
  announcements: ResidentAnnouncement[];
  visits: ResidentVisit[];
  packages: ResidentPackage[];
};

/**
 * Portal: los anuncios del residente, las entradas y los paquetes de su lote,
 * todo desde que es su residente. Sin el lote (lo dejó o se dio de baja), nada.
 */
export async function getResidentGateView(db: Db, session: ResidentSession, now: Date = new Date()): Promise<ResidentGateView> {
  assertRole(session, ["residente"]);
  const since = await residentSince(db, session);
  if (!since) return { announcements: [], visits: [], packages: [] };
  const today = toBogotaDay(now);
  const [announcements, visits, packages] = await Promise.all([
    db
      .select({
        id: gateAnnouncements.id,
        kind: gateAnnouncements.kind,
        visitorName: gateAnnouncements.visitorName,
        plate: gateAnnouncements.plate,
        startsOn: gateAnnouncements.startsOn,
        endsOn: gateAnnouncements.endsOn,
        status: gateAnnouncements.status,
        createdAt: gateAnnouncements.createdAt,
      })
      .from(gateAnnouncements)
      .where(
        and(
          eq(gateAnnouncements.projectId, session.projectId),
          eq(gateAnnouncements.lotId, session.lotId),
          eq(gateAnnouncements.residentId, session.residentId),
          gte(gateAnnouncements.createdAt, since),
        ),
      )
      .orderBy(desc(gateAnnouncements.endsOn), desc(gateAnnouncements.createdAt))
      .limit(GATE_PORTAL_LIST_LIMIT),
    db
      .select({
        id: gateVisits.id,
        kind: gateVisits.kind,
        visitorName: gateVisits.visitorName,
        plate: gateVisits.plate,
        announcementId: gateVisits.announcementId,
        outcome: gateVisits.outcome,
        recordedAt: gateVisits.recordedAt,
        exitedAt: gateVisits.exitedAt,
        voidedAt: gateVisits.voidedAt,
      })
      .from(gateVisits)
      .where(and(eq(gateVisits.projectId, session.projectId), eq(gateVisits.lotId, session.lotId), gte(gateVisits.recordedAt, since)))
      .orderBy(desc(gateVisits.recordedAt))
      .limit(GATE_PORTAL_LIST_LIMIT),
    db
      .select({
        id: gatePackages.id,
        description: gatePackages.description,
        carrier: gatePackages.carrier,
        status: gatePackages.status,
        receivedAt: gatePackages.receivedAt,
        closedAt: gatePackages.closedAt,
        recipientName: gatePackages.recipientName,
      })
      .from(gatePackages)
      .where(and(eq(gatePackages.projectId, session.projectId), eq(gatePackages.lotId, session.lotId), gte(gatePackages.receivedAt, since)))
      .orderBy(asc(sql`${gatePackages.status} <> 'pending'`), desc(gatePackages.receivedAt))
      .limit(GATE_PORTAL_LIST_LIMIT),
  ]);
  return {
    announcements: announcements.map(({ status, ...a }) => ({ ...a, view: announcementView({ status, ...a }, today) })),
    visits: visits.map(({ announcementId, outcome, voidedAt, ...v }) => ({
      ...v,
      announced: announcementId !== null,
      status: visitStatus({ outcome, exitedAt: v.exitedAt, voidedAt }),
    })),
    packages,
  };
}

/** Portal (inicio): paquetes por entregar del lote desde que es su residente. */
export async function countResidentPendingPackages(db: Db, session: ResidentSession): Promise<number> {
  assertRole(session, ["residente"]);
  const since = await residentSince(db, session);
  if (!since) return 0;
  const [row] = await db
    .select({ total: count() })
    .from(gatePackages)
    .where(
      and(
        eq(gatePackages.projectId, session.projectId),
        eq(gatePackages.lotId, session.lotId),
        eq(gatePackages.status, "pending"),
        gte(gatePackages.receivedAt, since),
      ),
    );
  return row?.total ?? 0;
}

// ——— Panel: lo de hoy ———

/** Residente del lote, como lo ve la portería: nombre y, solo para quien registra, teléfono. */
export type GateContact = { name: string; phone: string | null };

export type GateLot = { id: string; blockNumber: string; lotNumber: string };

export type GateTodayAnnouncement = {
  id: string;
  lot: GateLot;
  kind: GateVisitKind;
  visitorName: string;
  plate: string | null;
  startsOn: string;
  endsOn: string;
  /** Ya tiene una entrada sin salida: no admite otra. */
  inside: boolean;
  contact: GateContact | null;
};

export type GateInsideVisit = {
  id: string;
  lot: GateLot;
  kind: GateVisitKind;
  visitorName: string;
  plate: string | null;
  announced: boolean;
  authorizedBy: GateAuthorizer | null;
  recordedAt: Date;
  contact: GateContact | null;
};

export type GatePendingPackage = {
  id: string;
  lot: GateLot;
  description: string;
  carrier: string | null;
  receivedAt: Date;
  contact: GateContact | null;
};

export type GateBoard = {
  /** Lote buscado por manzana y lote, con su residente (o null si no tiene). */
  lot: { lot: GateLot; contact: GateContact | null } | null;
  /** Se buscó algo que no es un lote del proyecto. */
  lotNotFound: boolean;
  today: GateTodayAnnouncement[];
  inside: GateInsideVisit[];
  packages: GatePendingPackage[];
};

/** Tope de cada lista de la pantalla de hoy. */
const BOARD_LIMIT = 200;

/** Consejo lee sin el teléfono del residente. */
const seesPhone = (session: ProjectSession) => hasRole(session.role, PORTERIA_WRITE_ROLES);

/** Residente actual del lote (`left join`): nombre y teléfono, nada más. */
const currentResident = and(
  eq(lotResidents.projectId, lots.projectId),
  eq(lotResidents.lotId, lots.id),
);
const activeResident = and(eq(residents.projectId, lotResidents.projectId), eq(residents.id, lotResidents.residentId), isNull(residents.deletedAt));

function contactOf(session: ProjectSession, row: { residentName: string | null; residentPhone: string | null }): GateContact | null {
  if (row.residentName === null) return null;
  return { name: row.residentName, phone: seesPhone(session) ? row.residentPhone : null };
}

const lotOf = (row: { lotId: string; blockNumber: string; lotNumber: string }): GateLot => ({
  id: row.lotId,
  blockNumber: row.blockNumber,
  lotNumber: row.lotNumber,
});

/**
 * Panel: lo de hoy (anuncios vigentes, visitas adentro y paquetes por entregar),
 * todo o filtrado por la búsqueda: manzana y lote («4-12»), o nombre de la
 * visita (anuncios y visitas adentro).
 */
export async function getGateBoard(db: Db, session: ProjectSession, q: string | undefined, now: Date = new Date()): Promise<GateBoard> {
  assertRole(session, PORTERIA_READ_ROLES);
  const today = toBogotaDay(now);
  const search = q ? parseGateQuery(q) : null;
  const empty: GateBoard = { lot: null, lotNotFound: false, today: [], inside: [], packages: [] };
  if (search && "none" in search) return { ...empty, lotNotFound: true };

  let lotFilter: { lot: GateLot; contact: GateContact | null } | null = null;
  if (search && "lot" in search) {
    const [row] = await db
      .select({
        lotId: lots.id,
        blockNumber: lots.blockNumber,
        lotNumber: lots.lotNumber,
        residentName: residents.fullName,
        residentPhone: residents.phone,
      })
      .from(lots)
      .leftJoin(lotResidents, currentResident)
      .leftJoin(residents, activeResident)
      .where(and(eq(lots.projectId, session.projectId), eq(lots.blockNumber, search.lot.blockNumber), eq(lots.lotNumber, search.lot.lotNumber)));
    if (!row) return { ...empty, lotNotFound: true };
    lotFilter = { lot: lotOf(row), contact: contactOf(session, row) };
  }
  const name = search && "name" in search ? `%${escapeLike(search.name)}%` : null;
  const lotId = lotFilter?.lot.id;

  const [announcements, inside, packages] = await Promise.all([
    db
      .select({
        id: gateAnnouncements.id,
        lotId: lots.id,
        blockNumber: lots.blockNumber,
        lotNumber: lots.lotNumber,
        kind: gateAnnouncements.kind,
        visitorName: gateAnnouncements.visitorName,
        plate: gateAnnouncements.plate,
        startsOn: gateAnnouncements.startsOn,
        endsOn: gateAnnouncements.endsOn,
        residentName: residents.fullName,
        residentPhone: residents.phone,
        inside: sql<number>`exists (select 1 from gate_visits v where v.project_id = gate_announcements.project_id
          and v.announcement_id = gate_announcements.id and v.inside_marker = 1)`,
      })
      .from(gateAnnouncements)
      .innerJoin(lots, and(eq(lots.projectId, gateAnnouncements.projectId), eq(lots.id, gateAnnouncements.lotId)))
      // El residente del anuncio: si es vigente, sigue siendo el del lote.
      .leftJoin(
        residents,
        and(eq(residents.projectId, gateAnnouncements.projectId), eq(residents.id, gateAnnouncements.residentId), isNull(residents.deletedAt)),
      )
      .where(
        and(
          eq(gateAnnouncements.projectId, session.projectId),
          inForceOn(today),
          lotId ? eq(gateAnnouncements.lotId, lotId) : undefined,
          name ? like(gateAnnouncements.visitorName, name) : undefined,
        ),
      )
      .orderBy(...naturalOrder, asc(gateAnnouncements.createdAt))
      .limit(BOARD_LIMIT),
    db
      .select({
        id: gateVisits.id,
        lotId: lots.id,
        blockNumber: lots.blockNumber,
        lotNumber: lots.lotNumber,
        kind: gateVisits.kind,
        visitorName: gateVisits.visitorName,
        plate: gateVisits.plate,
        announcementId: gateVisits.announcementId,
        authorizedBy: gateVisits.authorizedBy,
        recordedAt: gateVisits.recordedAt,
        residentName: residents.fullName,
        residentPhone: residents.phone,
      })
      .from(gateVisits)
      .innerJoin(lots, and(eq(lots.projectId, gateVisits.projectId), eq(lots.id, gateVisits.lotId)))
      .leftJoin(lotResidents, currentResident)
      .leftJoin(residents, activeResident)
      .where(
        and(
          eq(gateVisits.projectId, session.projectId),
          eq(gateVisits.insideMarker, 1),
          lotId ? eq(gateVisits.lotId, lotId) : undefined,
          name ? like(gateVisits.visitorName, name) : undefined,
        ),
      )
      .orderBy(asc(gateVisits.recordedAt))
      .limit(BOARD_LIMIT),
    // Los paquetes no se buscan por nombre: solo todos o los del lote buscado.
    name
      ? Promise.resolve([])
      : db
          .select({
            id: gatePackages.id,
            lotId: lots.id,
            blockNumber: lots.blockNumber,
            lotNumber: lots.lotNumber,
            description: gatePackages.description,
            carrier: gatePackages.carrier,
            receivedAt: gatePackages.receivedAt,
            residentName: residents.fullName,
            residentPhone: residents.phone,
          })
          .from(gatePackages)
          .innerJoin(lots, and(eq(lots.projectId, gatePackages.projectId), eq(lots.id, gatePackages.lotId)))
          .leftJoin(lotResidents, currentResident)
          .leftJoin(residents, activeResident)
          .where(and(eq(gatePackages.projectId, session.projectId), eq(gatePackages.status, "pending"), lotId ? eq(gatePackages.lotId, lotId) : undefined))
          .orderBy(asc(gatePackages.receivedAt))
          .limit(BOARD_LIMIT),
  ]);

  return {
    lot: lotFilter,
    lotNotFound: false,
    today: announcements.map((a) => ({
      id: a.id,
      lot: lotOf(a),
      kind: a.kind,
      visitorName: a.visitorName ?? "",
      plate: a.plate,
      startsOn: a.startsOn,
      endsOn: a.endsOn,
      inside: Boolean(Number(a.inside)),
      contact: contactOf(session, a),
    })),
    inside: inside.map((v) => ({
      id: v.id,
      lot: lotOf(v),
      kind: v.kind,
      visitorName: v.visitorName ?? "",
      plate: v.plate,
      announced: v.announcementId !== null,
      authorizedBy: v.authorizedBy,
      recordedAt: v.recordedAt,
      contact: contactOf(session, v),
    })),
    packages: packages.map((p) => ({
      id: p.id,
      lot: lotOf(p),
      description: p.description ?? "",
      carrier: p.carrier,
      receivedAt: p.receivedAt,
      contact: contactOf(session, p),
    })),
  };
}

/** Lotes del proyecto para los formularios (sin residentes ni teléfonos). */
export async function listGateLots(db: Db, session: ProjectSession): Promise<GateLot[]> {
  assertRole(session, PORTERIA_WRITE_ROLES);
  return db
    .select({ id: lots.id, blockNumber: lots.blockNumber, lotNumber: lots.lotNumber })
    .from(lots)
    .where(eq(lots.projectId, session.projectId))
    .orderBy(...naturalOrder);
}

// ——— Panel: registrar ———

/** El lote es del proyecto de la sesión (nunca se confía en el id del cliente). */
async function assertProjectLot(tx: Db, session: ProjectSession, lotId: string): Promise<void> {
  const [row] = await tx.select({ id: lots.id }).from(lots).where(and(eq(lots.projectId, session.projectId), eq(lots.id, lotId)));
  if (!row) throw new UserError("El lote no existe.", "lotId");
}

/** Bloquea un anuncio vigente hoy del proyecto, o `UserError`. Bloquearlo turna a dos porteros a la vez. */
async function lockInForceAnnouncement(tx: Db, session: ProjectSession, announcementId: string, today: string) {
  if (!isUuid(announcementId)) throw new UserError(GATE_NOT_FOUND);
  const [row] = await tx
    .select({
      id: gateAnnouncements.id,
      lotId: gateAnnouncements.lotId,
      kind: gateAnnouncements.kind,
      visitorName: gateAnnouncements.visitorName,
      plate: gateAnnouncements.plate,
    })
    .from(gateAnnouncements)
    .where(and(eq(gateAnnouncements.projectId, session.projectId), eq(gateAnnouncements.id, announcementId)))
    .for("update");
  if (!row) throw new UserError(GATE_NOT_FOUND);
  // Vigencia leída después del bloqueo (cancelación o salida del residente recién hechas).
  const [inForce] = await tx
    .select({ id: gateAnnouncements.id })
    .from(gateAnnouncements)
    .where(and(eq(gateAnnouncements.projectId, session.projectId), eq(gateAnnouncements.id, row.id), inForceOn(today)));
  if (!inForce || row.visitorName === null) throw new UserError("El anuncio no está vigente hoy.");
  return { ...row, visitorName: row.visitorName };
}

const visitEntry = (session: ProjectSession, action: string, id: string, after: Record<string, unknown>, before?: Record<string, unknown>): AuditEntry => ({
  projectId: session.projectId,
  action,
  entityType: "gate_visit",
  entityId: id,
  ...(before ? { before } : {}),
  after,
});

/**
 * Entrada de una visita anunciada. Un anuncio de varios días admite varias
 * entradas, pero no una nueva mientras otra siga sin salida. Con el anuncio
 * bloqueado, dos porteros a la vez no crean dos entradas abiertas (y el único
 * de la base es la última defensa).
 */
export async function recordAnnouncedEntry(db: Db, session: ProjectSession, announcementId: string, now: Date = new Date()): Promise<{ id: string }> {
  assertRole(session, PORTERIA_WRITE_ROLES);
  const today = toBogotaDay(now);
  try {
    return await inTransaction(db, async (tx) => {
      const announcement = await lockInForceAnnouncement(tx, session, announcementId, today);
      const [open] = await tx
        .select({ id: gateVisits.id })
        .from(gateVisits)
        .where(and(eq(gateVisits.projectId, session.projectId), eq(gateVisits.announcementId, announcement.id), eq(gateVisits.insideMarker, 1)));
      if (open) throw new UserError("Esta visita ya está adentro: registra su salida antes de otra entrada.");
      const id = crypto.randomUUID();
      await tx.insert(gateVisits).values({
        id,
        projectId: session.projectId,
        lotId: announcement.lotId,
        announcementId: announcement.id,
        kind: announcement.kind,
        visitorName: announcement.visitorName,
        plate: announcement.plate,
        outcome: "entered",
        recordedAt: now,
        recordedBy: session.authUserId,
      });
      await recordAudit(
        tx,
        staffActor(session),
        visitEntry(session, "gate_visit.entered", id, { kind: announcement.kind, status: "inside", lotId: announcement.lotId, announcementId: announcement.id }),
      );
      return { id };
    });
  } catch (error) {
    if (uniqueViolation(error) === "gate_visits_open_announcement_unique") {
      throw new UserError("Esta visita ya está adentro: registra su salida antes de otra entrada.");
    }
    throw error;
  }
}

/** Visita no anunciada: con el lote, el tipo, el nombre, la placa opcional y quién la autorizó. */
export async function recordWalkIn(db: Db, session: ProjectSession, input: GateWalkInInput, now: Date = new Date()): Promise<{ id: string }> {
  assertRole(session, PORTERIA_WRITE_ROLES);
  return inTransaction(db, async (tx) => {
    await assertProjectLot(tx, session, input.lotId);
    const id = crypto.randomUUID();
    await tx.insert(gateVisits).values({
      id,
      projectId: session.projectId,
      lotId: input.lotId,
      kind: input.kind,
      visitorName: input.visitorName,
      plate: input.plate,
      outcome: "entered",
      authorizedBy: input.authorizedBy,
      recordedAt: now,
      recordedBy: session.authUserId,
    });
    await recordAudit(
      tx,
      staffActor(session),
      visitEntry(session, "gate_visit.entered", id, { kind: input.kind, status: "inside", lotId: input.lotId, authorizedBy: input.authorizedBy }),
    );
    return { id };
  });
}

/** No se permitió el ingreso, con un motivo: de un anuncio vigente o de alguien no anunciado. */
export async function recordDenial(db: Db, session: ProjectSession, input: GateDenialInput, now: Date = new Date()): Promise<{ id: string }> {
  assertRole(session, PORTERIA_WRITE_ROLES);
  const today = toBogotaDay(now);
  return inTransaction(db, async (tx) => {
    let visit: { lotId: string; announcementId: string | null; kind: GateVisitKind; visitorName: string; plate: string | null };
    if ("announcementId" in input) {
      const a = await lockInForceAnnouncement(tx, session, input.announcementId, today);
      visit = { lotId: a.lotId, announcementId: a.id, kind: a.kind, visitorName: a.visitorName, plate: a.plate };
    } else {
      await assertProjectLot(tx, session, input.lotId);
      visit = { lotId: input.lotId, announcementId: null, kind: input.kind, visitorName: input.visitorName, plate: input.plate };
    }
    const id = crypto.randomUUID();
    await tx.insert(gateVisits).values({
      id,
      projectId: session.projectId,
      ...visit,
      outcome: "denied",
      deniedReason: input.reason,
      recordedAt: now,
      recordedBy: session.authUserId,
    });
    await recordAudit(
      tx,
      staffActor(session),
      visitEntry(session, "gate_visit.denied", id, { kind: visit.kind, status: "denied", lotId: visit.lotId, announcementId: visit.announcementId }),
    );
    return { id };
  });
}

async function lockVisit(tx: Db, session: ProjectSession, visitId: string) {
  if (!isUuid(visitId)) throw new UserError(GATE_NOT_FOUND);
  const [row] = await tx
    .select({
      id: gateVisits.id,
      outcome: gateVisits.outcome,
      exitedAt: gateVisits.exitedAt,
      voidedAt: gateVisits.voidedAt,
      purgedAt: gateVisits.purgedAt,
      recordedAt: gateVisits.recordedAt,
    })
    .from(gateVisits)
    .where(and(eq(gateVisits.projectId, session.projectId), eq(gateVisits.id, visitId)))
    .for("update");
  if (!row) throw new UserError(GATE_NOT_FOUND);
  return row;
}

/** Salida: una sola vez, de una visita que entró y no está anulada. */
export async function recordExit(db: Db, session: ProjectSession, visitId: string, now: Date = new Date()): Promise<void> {
  assertRole(session, PORTERIA_WRITE_ROLES);
  await inTransaction(db, async (tx) => {
    const visit = await lockVisit(tx, session, visitId);
    if (visit.outcome !== "entered") throw new UserError("A esta visita no se le permitió el ingreso.");
    if (visit.voidedAt) throw new UserError("La visita está anulada.");
    if (visit.exitedAt) throw new UserError("La salida ya se registró.");
    // La salida va después de la entrada (check de la base); con relojes casi iguales, 1 ms después.
    const exitedAt = now > visit.recordedAt ? now : new Date(visit.recordedAt.getTime() + 1);
    await tx
      .update(gateVisits)
      .set({ exitedAt, exitedBy: session.authUserId })
      .where(and(eq(gateVisits.projectId, session.projectId), eq(gateVisits.id, visit.id)));
    await recordAudit(tx, staffActor(session), visitEntry(session, "gate_visit.exited", visit.id, { status: "left" }, { status: "inside" }));
  });
}

/** Anula un registro equivocado, con un motivo. No se deshace; si hace falta, se registra otro. */
export async function voidVisit(db: Db, session: ProjectSession, visitId: string, reason: string, now: Date = new Date()): Promise<void> {
  assertRole(session, PORTERIA_WRITE_ROLES);
  await inTransaction(db, async (tx) => {
    const visit = await lockVisit(tx, session, visitId);
    if (visit.voidedAt) throw new UserError("La visita ya está anulada.");
    if (visit.purgedAt) throw new UserError("Este registro ya no se puede anular.");
    const before = visitStatus(visit);
    await tx
      .update(gateVisits)
      .set({ voidedAt: now > visit.recordedAt ? now : visit.recordedAt, voidedBy: session.authUserId, voidReason: reason })
      .where(and(eq(gateVisits.projectId, session.projectId), eq(gateVisits.id, visit.id)));
    await recordAudit(tx, staffActor(session), visitEntry(session, "gate_visit.voided", visit.id, { status: "voided" }, { status: before }));
  });
}

/** Lote del proyecto con residente (activo): los paquetes solo se reciben para él. */
async function assertLotWithResident(tx: Db, session: ProjectSession, lotId: string): Promise<void> {
  await assertProjectLot(tx, session, lotId);
  const [row] = await tx
    .select({ id: residents.id })
    .from(lotResidents)
    .innerJoin(residents, and(eq(residents.projectId, lotResidents.projectId), eq(residents.id, lotResidents.residentId)))
    .where(and(eq(lotResidents.projectId, session.projectId), eq(lotResidents.lotId, lotId), isNull(residents.deletedAt)));
  if (!row) throw new UserError("El lote no tiene residente: no se pueden recibir paquetes para él.", "lotId");
}

const packageEntry = (session: ProjectSession, action: string, id: string, after: Record<string, unknown>, before?: Record<string, unknown>): AuditEntry => ({
  projectId: session.projectId,
  action,
  entityType: "gate_package",
  entityId: id,
  ...(before ? { before } : {}),
  after,
});

/** Paquete recibido para un lote con residente: queda «Por entregar». */
export async function receivePackage(db: Db, session: ProjectSession, input: GatePackageInput, now: Date = new Date()): Promise<{ id: string }> {
  assertRole(session, PORTERIA_WRITE_ROLES);
  return inTransaction(db, async (tx) => {
    await assertLotWithResident(tx, session, input.lotId);
    const id = crypto.randomUUID();
    await tx.insert(gatePackages).values({
      id,
      projectId: session.projectId,
      lotId: input.lotId,
      description: input.description,
      carrier: input.carrier,
      receivedAt: now,
      receivedBy: session.authUserId,
    });
    await recordAudit(tx, staffActor(session), packageEntry(session, "gate_package.received", id, { status: "pending", lotId: input.lotId }));
    return { id };
  });
}

async function closePackage(
  db: Db,
  session: ProjectSession,
  packageId: string,
  close: { status: "delivered"; recipientName: string } | { status: "returned"; reason: string },
  now: Date,
): Promise<void> {
  assertRole(session, PORTERIA_WRITE_ROLES);
  if (!isUuid(packageId)) throw new UserError(GATE_NOT_FOUND);
  await inTransaction(db, async (tx) => {
    const where = and(eq(gatePackages.projectId, session.projectId), eq(gatePackages.id, packageId));
    const [row] = await tx.select({ id: gatePackages.id, status: gatePackages.status, receivedAt: gatePackages.receivedAt }).from(gatePackages).where(where).for("update");
    if (!row) throw new UserError(GATE_NOT_FOUND);
    if (row.status !== "pending") throw new UserError("El paquete ya se entregó o se devolvió.");
    await tx
      .update(gatePackages)
      .set({
        status: close.status,
        closedAt: now > row.receivedAt ? now : row.receivedAt,
        closedBy: session.authUserId,
        ...(close.status === "delivered" ? { recipientName: close.recipientName } : { returnReason: close.reason }),
      })
      .where(where);
    await recordAudit(tx, staffActor(session), packageEntry(session, `gate_package.${close.status}`, row.id, { status: close.status }, { status: "pending" }));
  });
}

/** Entrega, con el nombre de quien lo recibe. No se deshace. */
export async function deliverPackage(db: Db, session: ProjectSession, packageId: string, recipientName: string, now: Date = new Date()): Promise<void> {
  await closePackage(db, session, packageId, { status: "delivered", recipientName }, now);
}

/** Devolución, con un motivo. No se deshace. */
export async function returnPackage(db: Db, session: ProjectSession, packageId: string, reason: string, now: Date = new Date()): Promise<void> {
  await closePackage(db, session, packageId, { status: "returned", reason }, now);
}

// ——— Panel: historial ———

export type GateHistoryVisit = {
  id: string;
  lot: GateLot;
  kind: GateVisitKind;
  visitorName: string | null;
  plate: string | null;
  announced: boolean;
  authorizedBy: GateAuthorizer | null;
  status: GateVisitStatus;
  deniedReason: string | null;
  voidReason: string | null;
  recordedAt: Date;
  exitedAt: Date | null;
};

export type GateHistoryPackage = {
  id: string;
  lot: GateLot;
  description: string | null;
  carrier: string | null;
  status: GatePackageStatus;
  recipientName: string | null;
  returnReason: string | null;
  receivedAt: Date;
  closedAt: Date | null;
};

export type GateHistory =
  | { view: "visitas"; rows: GateHistoryVisit[]; total: number; from: string | undefined; limitedFrom: string | null }
  | { view: "paquetes"; rows: GateHistoryPackage[]; total: number; from: string | undefined; limitedFrom: string | null };

/**
 * Panel: historial paginado de visitas o de paquetes, sin teléfonos. El portero
 * ve solo los últimos 7 días (hoy incluido); superadmin, admin y consejo, todo.
 */
export async function getGateHistory(db: Db, session: ProjectSession, filters: GateHistoryFilters, now: Date = new Date()): Promise<GateHistory> {
  assertRole(session, PORTERIA_READ_ROLES);
  const today = toBogotaDay(now);
  const limitedFrom = session.role === "portero" ? addDays(today, -(GATE_PORTERO_HISTORY_DAYS - 1)) : null;
  const from = limitedFrom && (!filters.from || filters.from < limitedFrom) ? limitedFrom : filters.from;
  const lotQuery = filters.lot ? parseGateQuery(filters.lot) : null;
  const lotCondition: SQL | undefined =
    lotQuery === null ? undefined : "lot" in lotQuery ? and(eq(lots.blockNumber, lotQuery.lot.blockNumber), eq(lots.lotNumber, lotQuery.lot.lotNumber)) : sql`false`;
  const offset = (filters.page - 1) * PAGE_SIZE;

  if (filters.view === "paquetes") {
    const where = and(
      eq(gatePackages.projectId, session.projectId),
      from ? gte(gatePackages.receivedAt, bogotaDayStart(from)) : undefined,
      filters.to ? lt(gatePackages.receivedAt, bogotaDayStart(addDays(filters.to, 1))) : undefined,
      lotCondition,
    );
    const base = () => db.select({ total: count() }).from(gatePackages).innerJoin(lots, and(eq(lots.projectId, gatePackages.projectId), eq(lots.id, gatePackages.lotId)));
    const [[total], rows] = await Promise.all([
      base().where(where),
      db
        .select({
          id: gatePackages.id,
          lotId: lots.id,
          blockNumber: lots.blockNumber,
          lotNumber: lots.lotNumber,
          description: gatePackages.description,
          carrier: gatePackages.carrier,
          status: gatePackages.status,
          recipientName: gatePackages.recipientName,
          returnReason: gatePackages.returnReason,
          receivedAt: gatePackages.receivedAt,
          closedAt: gatePackages.closedAt,
        })
        .from(gatePackages)
        .innerJoin(lots, and(eq(lots.projectId, gatePackages.projectId), eq(lots.id, gatePackages.lotId)))
        .where(where)
        .orderBy(desc(gatePackages.receivedAt), desc(gatePackages.id))
        .limit(PAGE_SIZE)
        .offset(offset),
    ]);
    return {
      view: "paquetes",
      total: total?.total ?? 0,
      from,
      limitedFrom,
      rows: rows.map(({ lotId, blockNumber, lotNumber, ...p }) => ({ ...p, lot: lotOf({ lotId, blockNumber, lotNumber }) })),
    };
  }

  const where = and(
    eq(gateVisits.projectId, session.projectId),
    from ? gte(gateVisits.recordedAt, bogotaDayStart(from)) : undefined,
    filters.to ? lt(gateVisits.recordedAt, bogotaDayStart(addDays(filters.to, 1))) : undefined,
    filters.kind ? eq(gateVisits.kind, filters.kind) : undefined,
    lotCondition,
  );
  const [[total], rows] = await Promise.all([
    db
      .select({ total: count() })
      .from(gateVisits)
      .innerJoin(lots, and(eq(lots.projectId, gateVisits.projectId), eq(lots.id, gateVisits.lotId)))
      .where(where),
    db
      .select({
        id: gateVisits.id,
        lotId: lots.id,
        blockNumber: lots.blockNumber,
        lotNumber: lots.lotNumber,
        kind: gateVisits.kind,
        visitorName: gateVisits.visitorName,
        plate: gateVisits.plate,
        announcementId: gateVisits.announcementId,
        authorizedBy: gateVisits.authorizedBy,
        outcome: gateVisits.outcome,
        deniedReason: gateVisits.deniedReason,
        voidReason: gateVisits.voidReason,
        recordedAt: gateVisits.recordedAt,
        exitedAt: gateVisits.exitedAt,
        voidedAt: gateVisits.voidedAt,
      })
      .from(gateVisits)
      .innerJoin(lots, and(eq(lots.projectId, gateVisits.projectId), eq(lots.id, gateVisits.lotId)))
      .where(where)
      .orderBy(desc(gateVisits.recordedAt), desc(gateVisits.id))
      .limit(PAGE_SIZE)
      .offset(offset),
  ]);
  return {
    view: "visitas",
    total: total?.total ?? 0,
    from,
    limitedFrom,
    rows: rows.map(({ lotId, blockNumber, lotNumber, announcementId, outcome, voidedAt, ...v }) => ({
      ...v,
      lot: lotOf({ lotId, blockNumber, lotNumber }),
      announced: announcementId !== null,
      status: visitStatus({ outcome, exitedAt: v.exitedAt, voidedAt }),
    })),
  };
}

// ——— Limpieza de datos personales ———

export type GatePurgeResult = { announcements: number; visits: number; packages: number };

/**
 * Borra el nombre, la placa y los textos libres de lo cerrado hace más de
 * `retentionDays` días: anuncios cancelados o ya terminados, visitas con salida,
 * rechazadas o anuladas, y paquetes entregados o devueltos. Nunca toca una
 * visita adentro ni un paquete por entregar. Se conservan lote, tipo, fechas y
 * estado. Cada proyecto en su transacción, con un registro en `audit_log` (solo
 * los contadores). Ejecutarla otra vez no cambia nada más (`purged_at`).
 */
export async function purgeGateData(db: Db, now: Date, retentionDays: number): Promise<GatePurgeResult> {
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
  const cutoffDay = toBogotaDay(cutoff);
  const announcementsDue = and(
    isNull(gateAnnouncements.purgedAt),
    or(
      and(eq(gateAnnouncements.status, "cancelled"), lt(gateAnnouncements.cancelledAt, cutoff)),
      and(eq(gateAnnouncements.status, "active"), lt(gateAnnouncements.endsOn, cutoffDay)),
    ),
  );
  // Cerrada: no está adentro; su cierre es la última de sus fechas (entrada o rechazo, salida, anulación).
  const visitsDue = and(
    isNull(gateVisits.purgedAt),
    isNull(gateVisits.insideMarker),
    sql`greatest(${gateVisits.recordedAt}, coalesce(${gateVisits.exitedAt}, ${gateVisits.recordedAt}), coalesce(${gateVisits.voidedAt}, ${gateVisits.recordedAt})) < ${cutoff}`,
  );
  const packagesDue = and(isNull(gatePackages.purgedAt), ne(gatePackages.status, "pending"), isNotNull(gatePackages.closedAt), lt(gatePackages.closedAt, cutoff));

  const projectIds = new Set<string>();
  const [a, v, p] = await Promise.all([
    db.selectDistinct({ projectId: gateAnnouncements.projectId }).from(gateAnnouncements).where(announcementsDue),
    db.selectDistinct({ projectId: gateVisits.projectId }).from(gateVisits).where(visitsDue),
    db.selectDistinct({ projectId: gatePackages.projectId }).from(gatePackages).where(packagesDue),
  ]);
  for (const row of [...a, ...v, ...p]) projectIds.add(row.projectId);

  const result: GatePurgeResult = { announcements: 0, visits: 0, packages: 0 };
  for (const projectId of [...projectIds].sort()) {
    const counts = await inTransaction(db, async (tx) => {
      const ids = async <T extends { id: string }>(rows: Promise<T[]>) => (await rows).map((r) => r.id);
      const announcementIds = await ids(
        tx.select({ id: gateAnnouncements.id }).from(gateAnnouncements).where(and(eq(gateAnnouncements.projectId, projectId), announcementsDue)).for("update"),
      );
      const visitIds = await ids(tx.select({ id: gateVisits.id }).from(gateVisits).where(and(eq(gateVisits.projectId, projectId), visitsDue)).for("update"));
      const packageIds = await ids(tx.select({ id: gatePackages.id }).from(gatePackages).where(and(eq(gatePackages.projectId, projectId), packagesDue)).for("update"));
      if (announcementIds.length > 0) {
        await tx
          .update(gateAnnouncements)
          .set({ visitorName: null, plate: null, purgedAt: now })
          .where(and(eq(gateAnnouncements.projectId, projectId), inArray(gateAnnouncements.id, announcementIds)));
      }
      if (visitIds.length > 0) {
        await tx
          .update(gateVisits)
          .set({ visitorName: null, plate: null, deniedReason: null, voidReason: null, purgedAt: now })
          .where(and(eq(gateVisits.projectId, projectId), inArray(gateVisits.id, visitIds)));
      }
      if (packageIds.length > 0) {
        await tx
          .update(gatePackages)
          .set({ description: null, carrier: null, recipientName: null, returnReason: null, purgedAt: now })
          .where(and(eq(gatePackages.projectId, projectId), inArray(gatePackages.id, packageIds)));
      }
      const counts = { announcements: announcementIds.length, visits: visitIds.length, packages: packageIds.length };
      if (counts.announcements + counts.visits + counts.packages > 0) {
        await recordSystemAudit(tx, {
          projectId,
          action: "gate_purge.done",
          entityType: "gate_purge",
          entityId: crypto.randomUUID(),
          after: { ...counts, retentionDays },
        });
      }
      return counts;
    });
    result.announcements += counts.announcements;
    result.visits += counts.visits;
    result.packages += counts.packages;
  }
  return result;
}
