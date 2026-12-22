import "server-only";

import { and, asc, count, desc, eq, inArray, isNotNull, isNull, ne, notExists, sql } from "drizzle-orm";

import { ADMIN_CONSENT_VERSION } from "@/config/auth";
import type { DataConsentChannel } from "@/config/consent";
import { PAGE_SIZE, type ResidentRelation } from "@/config/lots";
import { WRITE_ROLES } from "@/config/roles";
import { lotResidents, lots, residents } from "@/db/schema";
import type { CurrentFeeChoice } from "@/lib/current-fee";
import { toBogotaDay } from "@/lib/dates";
import type {
  CreateResidentInput,
  ResidentFilters,
  UpdateResidentInput,
} from "@/lib/validation/resident";

import { type AssignmentFeeOptions, createAssignmentFees } from "./assignment-fees";
import { recordAudit } from "./audit";
import { documentLast4, hashDocument } from "./auth/crypto";
import { revokeResidentSessions } from "./auth/resident-sessions";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { uniqueViolation, UserError } from "./errors";
import { naturalOrder } from "./lots";
import { BalanceUnavailableError, computeLotBalance } from "./payments/lot-fees";
import { assertRole } from "./session";
import { inTransaction } from "./transaction";

export type ResidentLot = {
  lotId: string;
  blockNumber: string;
  lotNumber: string;
  relation: ResidentRelation;
};
/** Un lote elegido para el residente (por id, nunca por texto libre). */
export type WantedLot = { lotId: string; relation: ResidentRelation };
export type FreeLot = { id: string; blockNumber: string; lotNumber: string };

export type ResidentRow = {
  id: string;
  fullName: string;
  /** Lo único de la cédula que sale de la base. */
  documentLast4: string;
  phone: string | null;
  email: string | null;
  /** Día en Colombia (`2026-12-16`), o null si aún no ha autorizado. */
  consentDate: string | null;
  consentChannel: DataConsentChannel | null;
  lots: ResidentLot[];
};

/** Escapa `%`, `_` y la barra invertida para usar el texto tal cual en un `like`. */
const likeContains = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export async function listResidents(
  db: Db,
  session: ProjectSession,
  filters: ResidentFilters,
): Promise<{ rows: ResidentRow[]; total: number; page: number }> {
  const { projectId } = session;
  const conditions = [eq(residents.projectId, projectId), isNull(residents.deletedAt)];
  if (/^\d+$/.test(filters.q)) {
    conditions.push(sql`right(${residents.documentLast4}, ${filters.q.length}) = ${filters.q}`);
  } else if (filters.q) {
    // La intercalación de la base (utf8mb4_unicode_ci) ignora mayúsculas y tildes (también la ñ).
    conditions.push(sql`${residents.fullName} like ${likeContains(filters.q)}`);
  }
  const where = and(...conditions);

  const [totals] = await db.select({ total: count() }).from(residents).where(where);
  const total = totals?.total ?? 0;
  const page = Math.min(filters.page, Math.max(1, Math.ceil(total / PAGE_SIZE)));
  const people = await db
    .select({
      id: residents.id,
      fullName: residents.fullName,
      documentLast4: residents.documentLast4,
      phone: residents.phone,
      email: residents.email,
      consentAt: residents.dataConsentAt,
      consentChannel: residents.dataConsentChannel,
    })
    .from(residents)
    .where(where)
    // Por la intercalación: sin distinguir mayúsculas ni tildes.
    .orderBy(asc(residents.fullName), asc(residents.id))
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);

  const byResident = await lotsOf(db, projectId, people.map((p) => p.id));
  const rows = people.map(({ consentAt, ...p }) => ({
    ...p,
    consentDate: consentAt ? toBogotaDay(consentAt) : null,
    lots: byResident.get(p.id) ?? [],
  }));
  return { rows, total, page };
}

async function lotsOf(db: Db, projectId: string, ids: string[]): Promise<Map<string, ResidentLot[]>> {
  const result = new Map<string, ResidentLot[]>();
  if (ids.length === 0) return result;
  const links = await db
    .select({
      residentId: lotResidents.residentId,
      lotId: lots.id,
      blockNumber: lots.blockNumber,
      lotNumber: lots.lotNumber,
      relation: lotResidents.relation,
    })
    .from(lotResidents)
    .innerJoin(lots, and(eq(lots.id, lotResidents.lotId), eq(lots.projectId, lotResidents.projectId)))
    .where(and(eq(lotResidents.projectId, projectId), inArray(lotResidents.residentId, ids)))
    .orderBy(...naturalOrder);
  for (const { residentId, ...lot } of links) {
    result.set(residentId, [...(result.get(residentId) ?? []), lot]);
  }
  return result;
}

/** Lotes que se pueden asignar: del proyecto de la sesión, disponibles y sin residente. */
export async function listFreeLots(db: Db, session: ProjectSession): Promise<FreeLot[]> {
  assertRole(session, WRITE_ROLES);
  return db
    .select({ id: lots.id, blockNumber: lots.blockNumber, lotNumber: lots.lotNumber })
    .from(lots)
    .where(
      and(
        eq(lots.projectId, session.projectId),
        eq(lots.status, "available"),
        notExists(
          db
            .select({ one: sql`1` })
            .from(lotResidents)
            .where(and(eq(lotResidents.projectId, lots.projectId), eq(lotResidents.lotId, lots.id))),
        ),
      ),
    )
    .orderBy(...naturalOrder);
}

export const lotLabel = (l: { blockNumber: string; lotNumber: string }) =>
  `La manzana ${l.blockNumber}, lote ${l.lotNumber}`;

const TAKEN = "ya está asignado a otro residente.";
const RACE = `Uno de los lotes ${TAKEN} Alguien lo asignó mientras guardabas: revisa la lista.`;

/**
 * Deja al residente con exactamente los lotes pedidos. Bloquea los lotes,
 * comprueba que sean del proyecto, que nadie más los tenga y que los nuevos
 * estén disponibles; los nuevos pasan a vendido y reciben las cuotas ya
 * generadas para el resto de lotes (`createAssignmentFees`). Todo con su
 * auditoría, en la transacción de quien llama. Devuelve los lotes que quedaron.
 */
export async function syncResidentLots(
  tx: Db,
  session: ProjectSession,
  residentId: string,
  wanted: WantedLot[],
  current: ResidentLot[],
  feeOptions: AssignmentFeeOptions,
): Promise<ResidentLot[]> {
  const { projectId } = session;
  const ids = wanted.map((w) => w.lotId);
  const found = await tx
    .select({ id: lots.id, blockNumber: lots.blockNumber, lotNumber: lots.lotNumber, status: lots.status })
    .from(lots)
    .where(and(eq(lots.projectId, projectId), inArray(lots.id, ids)))
    // Siempre en el mismo orden, para que dos altas a la vez no se bloqueen entre sí.
    .orderBy(asc(lots.id))
    .for("update");
  const byId = new Map(found.map((l) => [l.id, l]));
  const chosen = wanted.map((w) => {
    const lot = byId.get(w.lotId);
    if (!lot) throw new UserError("Uno de los lotes elegidos no existe en este proyecto.", "lots");
    return { ...w, lot };
  });

  const holders = await tx
    .select({ lotId: lotResidents.lotId })
    .from(lotResidents)
    .where(
      and(
        eq(lotResidents.projectId, projectId),
        inArray(lotResidents.lotId, ids),
        ne(lotResidents.residentId, residentId),
      ),
    );
  const taken = new Set(holders.map((h) => h.lotId));
  const owned = new Set(current.map((l) => l.lotId));
  for (const { lot } of chosen) {
    if (taken.has(lot.id)) throw new UserError(`${lotLabel(lot)} ${TAKEN}`, "lots");
    if (!owned.has(lot.id) && lot.status !== "available") {
      throw new UserError(
        `${lotLabel(lot)} está vendido y no tiene residente. Revisa su estado en Lotes antes de asignarlo.`,
        "lots",
      );
    }
  }

  const added = chosen.filter((c) => !owned.has(c.lotId));
  const removed = current.filter((l) => !ids.includes(l.lotId));
  const changed = chosen.filter((c) => {
    const before = current.find((l) => l.lotId === c.lotId);
    return before !== undefined && before.relation !== c.relation;
  });

  if (removed.length > 0) {
    const removedIds = removed.map((l) => l.lotId);
    // Sus sesiones abiertas con esos lotes se cierran ya, no en la siguiente petición.
    await revokeResidentSessions(tx, { projectId, residentId, lotIds: removedIds });
    await tx.delete(lotResidents).where(
      and(
        eq(lotResidents.projectId, projectId),
        eq(lotResidents.residentId, residentId),
        inArray(lotResidents.lotId, removedIds),
      ),
    );
  }
  for (const c of changed) {
    await tx
      .update(lotResidents)
      .set({ relation: c.relation })
      .where(
        and(
          eq(lotResidents.projectId, projectId),
          eq(lotResidents.residentId, residentId),
          eq(lotResidents.lotId, c.lotId),
        ),
      );
  }
  if (added.length > 0) {
    await tx
      .insert(lotResidents)
      .values(added.map((a) => ({ projectId, residentId, lotId: a.lotId, relation: a.relation })));
    await tx
      .update(lots)
      .set({ status: "sold" })
      .where(and(eq(lots.projectId, projectId), inArray(lots.id, added.map((a) => a.lotId))));
  }

  const removedStatus = new Map(
    removed.length === 0
      ? []
      : (
          await tx
            .select({ id: lots.id, status: lots.status })
            .from(lots)
            .where(and(eq(lots.projectId, projectId), inArray(lots.id, removed.map((l) => l.lotId))))
        ).map((l) => [l.id, l.status]),
  );
  const entries = [
    ...added.map((a) => ({
      projectId,
      action: "lot.assigned",
      entityType: "lot" as const,
      entityId: a.lotId,
      before: { status: a.lot.status, residentId: null },
      after: { status: "sold", residentId, relation: a.relation },
    })),
    ...removed.map((l) => ({
      projectId,
      action: "lot.unassigned",
      entityType: "lot" as const,
      entityId: l.lotId,
      before: { status: removedStatus.get(l.lotId), residentId, relation: l.relation },
      // Quitarle el residente no deshace la venta: el estado se cambia en Lotes.
      after: { status: removedStatus.get(l.lotId), residentId: null },
    })),
  ];
  if (entries.length > 0) await recordAudit(tx, session, ...entries);
  await createAssignmentFees(
    tx,
    session,
    added.map((a) => a.lotId),
    feeOptions,
  );

  return chosen.map(({ lotId, relation, lot }) => ({
    lotId,
    relation,
    blockNumber: lot.blockNumber,
    lotNumber: lot.lotNumber,
  }));
}

/** El formulario pide solo el día: se guarda a mediodía en Colombia, sin quedar en el futuro. */
function consentInstant(day: string, now: Date): Date {
  const noon = new Date(`${day}T12:00:00-05:00`);
  return noon > now ? now : noon;
}

const lotLabels = (items: ResidentLot[]) =>
  items.map((l) => `${l.blockNumber}-${l.lotNumber}:${l.relation}`).sort();

export async function rejectDuplicate<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const constraint = uniqueViolation(error);
    if (constraint === "residents_project_document_unique") {
      throw new UserError("Ya hay un residente con esa cédula en el proyecto.", "cedula");
    }
    // `PRIMARY`: la llave primaria (lote, residente) de `lot_residents`; la de `residents` es un UUID nuevo.
    if (constraint === "lot_residents_project_lot_unique" || constraint === "PRIMARY") {
      throw new UserError(RACE, "lots");
    }
    throw error;
  }
}

type Deps = { db: Db; session: ProjectSession; secret: string; now: Date };

const PORTAL_ONLY = "El medio “Portal del residente” solo lo registra el propio residente al ingresar.";

export async function createResident(
  { db, session, secret, now }: Deps,
  input: CreateResidentInput,
  currentFee?: CurrentFeeChoice,
): Promise<string> {
  assertRole(session, WRITE_ROLES);
  if (input.consentChannel === "portal") throw new UserError(PORTAL_ONLY, "consentChannel");
  const { projectId } = session;
  const consentAt = consentInstant(input.consentDate, now);

  return rejectDuplicate(() =>
    inTransaction(db, async (tx) => {
      // Id generado aquí: MariaDB no tiene `returning` en Drizzle.
      const created = { id: crypto.randomUUID() };
      await tx.insert(residents).values({
        id: created.id,
        projectId,
        fullName: input.fullName,
        documentHash: hashDocument(secret, input.cedula),
        documentLast4: documentLast4(input.cedula),
        phone: input.phone,
        email: input.email,
        dataConsentAt: consentAt,
        dataConsentVersion: ADMIN_CONSENT_VERSION,
        dataConsentChannel: input.consentChannel,
      });
      const assigned = await syncResidentLots(tx, session, created.id, input.lots, [], {
        today: toBogotaDay(now),
        currentFee: () => currentFee,
      });
      await recordAudit(tx, session, {
        projectId,
        action: "resident.created",
        entityType: "resident",
        entityId: created.id,
        after: {
          fullName: input.fullName,
          hasPhone: input.phone !== null,
          hasEmail: input.email !== null,
          lots: lotLabels(assigned),
          dataConsentAt: consentAt.toISOString(),
          dataConsentVersion: ADMIN_CONSENT_VERSION,
          dataConsentChannel: input.consentChannel,
        },
      });
      return created.id;
    }),
  );
}

export async function updateResident(
  { db, session, secret, now }: Deps,
  residentId: string,
  input: UpdateResidentInput,
  currentFee?: CurrentFeeChoice,
): Promise<void> {
  assertRole(session, WRITE_ROLES);
  const { projectId } = session;
  const where = and(
    eq(residents.id, residentId),
    eq(residents.projectId, projectId),
    isNull(residents.deletedAt),
  );

  await rejectDuplicate(() =>
    inTransaction(db, async (tx) => {
      const [current] = await tx.select().from(residents).where(where).for("update");
      if (!current) throw new UserError("El residente no existe en este proyecto.");
      const currentLots = (await lotsOf(tx, projectId, [residentId])).get(residentId) ?? [];

      const sameConsent =
        current.dataConsentAt !== null &&
        toBogotaDay(current.dataConsentAt) === input.consentDate &&
        current.dataConsentChannel === input.consentChannel;
      if (!sameConsent && input.consentChannel === "portal") {
        throw new UserError(PORTAL_ONLY, "consentChannel");
      }
      const consent = sameConsent
        ? {
            dataConsentAt: current.dataConsentAt,
            dataConsentVersion: current.dataConsentVersion,
            dataConsentChannel: current.dataConsentChannel,
          }
        : {
            dataConsentAt: consentInstant(input.consentDate, now),
            dataConsentVersion: ADMIN_CONSENT_VERSION,
            dataConsentChannel: input.consentChannel,
          };
      const documentHash = input.cedula ? hashDocument(secret, input.cedula) : current.documentHash;

      await tx
        .update(residents)
        .set({
          ...consent,
          fullName: input.fullName,
          phone: input.phone,
          email: input.email,
          documentHash,
          documentLast4: input.cedula ? documentLast4(input.cedula) : current.documentLast4,
        })
        .where(where);
      const assigned = await syncResidentLots(tx, session, residentId, input.lots, currentLots, {
        today: toBogotaDay(now),
        currentFee: () => currentFee,
      });

      const snapshot = (
        fullName: string,
        items: ResidentLot[],
        c: typeof consent,
      ): Record<string, unknown> => ({
        fullName,
        lots: lotLabels(items),
        dataConsentAt: c.dataConsentAt?.toISOString() ?? null,
        dataConsentVersion: c.dataConsentVersion,
        dataConsentChannel: c.dataConsentChannel,
      });
      const before = snapshot(current.fullName, currentLots, current);
      // De los datos sensibles solo queda si cambiaron, no su valor.
      const changed = {
        documentChanged: documentHash !== current.documentHash,
        phoneChanged: input.phone !== current.phone,
        emailChanged: input.email !== current.email,
      };
      const after = snapshot(input.fullName, assigned, consent);
      if (JSON.stringify(before) === JSON.stringify(after) && !Object.values(changed).some(Boolean)) {
        return;
      }
      await recordAudit(tx, session, {
        projectId,
        action: "resident.updated",
        entityType: "resident",
        entityId: residentId,
        before,
        after: { ...after, ...changed },
      });
    }),
  );
}

/** Saldo de un lote al dar de baja a su residente. El saldo es del lote, no del residente. */
export type LotBalanceSnapshot =
  | { ok: true; capital: number; interest: number; credit: number }
  /** Falta un parámetro de mora (IBC o tasa): no se supone ningún valor. */
  | { ok: false; reason: string };

export type DeletionLot = {
  lotId: string;
  blockNumber: string;
  lotNumber: string;
  balance: LotBalanceSnapshot;
};
export type ResidentDeletionPreview = { fullName: string; lots: DeletionLot[] };

/** Mismo cálculo que el portal y el estado de cuenta (`computeLotBalance` → `lotStatement`). */
async function balanceSnapshot(db: Db, projectId: string, lotId: string, asOf: string): Promise<LotBalanceSnapshot> {
  try {
    const { capital, interest, credit } = await computeLotBalance(db, { projectId, lotId }, asOf);
    return { ok: true, capital, interest, credit };
  } catch (error) {
    if (error instanceof BalanceUnavailableError) return { ok: false, reason: error.reason };
    throw error;
  }
}

const NOT_FOUND = "El residente no existe en este proyecto.";

/** Lo que muestra el diálogo de confirmación: los lotes que quedarán disponibles y sus saldos. */
export async function previewResidentDeletion(
  db: Db,
  session: ProjectSession,
  residentId: string,
  asOf: string,
): Promise<ResidentDeletionPreview> {
  assertRole(session, WRITE_ROLES);
  const { projectId } = session;
  const [resident] = await db
    .select({ fullName: residents.fullName })
    .from(residents)
    .where(and(eq(residents.id, residentId), eq(residents.projectId, projectId), isNull(residents.deletedAt)));
  if (!resident) throw new UserError(NOT_FOUND);
  const held = (await lotsOf(db, projectId, [residentId])).get(residentId) ?? [];
  const lotsWithBalance = await Promise.all(
    held.map(async (l) => ({
      lotId: l.lotId,
      blockNumber: l.blockNumber,
      lotNumber: l.lotNumber,
      balance: await balanceSnapshot(db, projectId, l.lotId, asOf),
    })),
  );
  return { fullName: resident.fullName, lots: lotsWithBalance };
}

/**
 * Baja lógica del residente, en una sola transacción: marca `deleted_at` y
 * `deleted_by`, quita sus asignaciones (el lote se puede reasignar después),
 * pasa esos lotes a disponible y deja en `audit_log` la baja y cada lote, con
 * el saldo que tenía en ese momento. El saldo sigue en el lote. La fila del
 * residente nunca se borra. Devuelve cuántos lotes quedaron disponibles.
 */
export async function deleteResident(
  { db, session, now }: { db: Db; session: ProjectSession; now: Date },
  residentId: string,
): Promise<{ releasedLots: number }> {
  assertRole(session, WRITE_ROLES);
  const { projectId } = session;
  const asOf = toBogotaDay(now);

  return inTransaction(db, async (tx) => {
    const where = and(eq(residents.id, residentId), eq(residents.projectId, projectId), isNull(residents.deletedAt));
    const [resident] = await tx.select({ fullName: residents.fullName }).from(residents).where(where).for("update");
    if (!resident) throw new UserError(NOT_FOUND);

    const held = (await lotsOf(tx, projectId, [residentId])).get(residentId) ?? [];
    const ids = held.map((l) => l.lotId);
    const locked =
      ids.length === 0
        ? []
        : await tx
            .select({ id: lots.id, status: lots.status })
            .from(lots)
            .where(and(eq(lots.projectId, projectId), inArray(lots.id, ids)))
            // Mismo orden que `syncResidentLots`, para no bloquearse entre sí.
            .orderBy(asc(lots.id))
            .for("update");
    const statusOf = new Map(locked.map((l) => [l.id, l.status]));
    const balances = new Map<string, LotBalanceSnapshot>();
    for (const id of ids) balances.set(id, await balanceSnapshot(tx, projectId, id, asOf));

    if (ids.length > 0) {
      await tx
        .delete(lotResidents)
        .where(and(eq(lotResidents.projectId, projectId), eq(lotResidents.residentId, residentId)));
      await tx
        .update(lots)
        .set({ status: "available" })
        .where(and(eq(lots.projectId, projectId), inArray(lots.id, ids)));
    }
    await revokeResidentSessions(tx, { projectId, residentId });
    await tx.update(residents).set({ deletedAt: now, deletedBy: session.authUserId }).where(where);

    // Sin cédula ni teléfono: solo el nombre, los lotes y los saldos.
    await recordAudit(
      tx,
      session,
      {
        projectId,
        action: "resident.deleted",
        entityType: "resident",
        entityId: residentId,
        before: { fullName: resident.fullName, lots: lotLabels(held), deletedAt: null },
        after: { fullName: resident.fullName, lots: [], deletedAt: now.toISOString() },
      },
      ...held.map((l) => ({
        projectId,
        action: "lot.released",
        entityType: "lot" as const,
        entityId: l.lotId,
        before: {
          status: statusOf.get(l.lotId),
          residentId,
          relation: l.relation,
          // Saldo al momento de la baja; sigue en el lote.
          balance: balances.get(l.lotId),
          balanceAsOf: asOf,
        },
        after: { status: "available", residentId: null },
      })),
    );
    return { releasedLots: held.length };
  });
}

export type DeactivatedResidentRow = {
  id: string;
  fullName: string;
  documentLast4: string;
  /** Día de la baja en Colombia (`2026-12-18`). */
  deletedOn: string;
};

/** Residentes dados de baja del proyecto de la sesión, el más reciente primero. */
export async function listDeactivatedResidents(
  db: Db,
  session: ProjectSession,
  requestedPage: number,
): Promise<{ rows: DeactivatedResidentRow[]; total: number; page: number }> {
  const where = and(eq(residents.projectId, session.projectId), isNotNull(residents.deletedAt));
  const [totals] = await db.select({ total: count() }).from(residents).where(where);
  const total = totals?.total ?? 0;
  const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / PAGE_SIZE)));
  const people = await db
    .select({
      id: residents.id,
      fullName: residents.fullName,
      documentLast4: residents.documentLast4,
      deletedAt: residents.deletedAt,
    })
    .from(residents)
    .where(where)
    .orderBy(desc(residents.deletedAt), asc(residents.id))
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);
  const rows = people.map(({ deletedAt, ...p }) => ({
    ...p,
    // `where` garantiza que no es null.
    deletedOn: deletedAt ? toBogotaDay(deletedAt) : "",
  }));
  return { rows, total, page };
}

/**
 * Reactiva a un residente dado de baja con al menos un lote disponible y sin
 * residente, en una sola transacción: quita la baja, le asigna los lotes (que
 * pasan a vendido, con su auditoría) y registra la reactivación. Si mientras
 * tanto hay otro residente activo con su misma cédula, no se reactiva.
 */
export async function reactivateResident(
  { db, session, now = new Date() }: { db: Db; session: ProjectSession; now?: Date },
  residentId: string,
  wanted: WantedLot[],
  currentFee?: CurrentFeeChoice,
): Promise<void> {
  assertRole(session, WRITE_ROLES);
  if (wanted.length === 0) throw new UserError("Asigna al menos un lote.", "lots");
  const { projectId } = session;

  await rejectDuplicate(() =>
    inTransaction(db, async (tx) => {
      const where = and(
        eq(residents.id, residentId),
        eq(residents.projectId, projectId),
        isNotNull(residents.deletedAt),
      );
      const [current] = await tx
        .select({ fullName: residents.fullName, deletedAt: residents.deletedAt })
        .from(residents)
        .where(where)
        .for("update");
      if (!current?.deletedAt) throw new UserError("El residente no está desactivado en este proyecto.");

      await tx.update(residents).set({ deletedAt: null, deletedBy: null }).where(where);
      const assigned = await syncResidentLots(tx, session, residentId, wanted, [], {
        today: toBogotaDay(now),
        currentFee: () => currentFee,
      });
      await recordAudit(tx, session, {
        projectId,
        action: "resident.reactivated",
        entityType: "resident",
        entityId: residentId,
        before: { fullName: current.fullName, lots: [], deletedAt: current.deletedAt.toISOString() },
        after: { fullName: current.fullName, lots: lotLabels(assigned), deletedAt: null },
      });
    }),
  );
}
