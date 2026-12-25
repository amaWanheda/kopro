import "server-only";

import { and, asc, count, desc, eq, inArray, isNotNull, isNull, like, ne, notExists, sql, type SQL } from "drizzle-orm";
import { z } from "zod";

import type { ReviewNotice } from "@/lib/review-notice";

import { ADMIN_CONSENT_VERSION } from "@/config/auth";
import type { DataConsentChannel } from "@/config/consent";
import { PAGE_SIZE, type ResidentRelation } from "@/config/lots";
import { WRITE_ROLES } from "@/config/roles";
import { lotResidents, lots, residents } from "@/db/schema";
import type { CurrentFeeChoice, ExtraFeeChoices } from "@/lib/current-fee";
import { toBogotaDay } from "@/lib/dates";
import {
  residentSearchTerm,
  type CreateResidentInput,
  type ResidentFilters,
  type UpdateResidentInput,
} from "@/lib/validation/resident";

import { type AssignmentFeeOptions, createAssignmentFees } from "./assignment-fees";
import { recordAudit } from "./audit";
import { documentLast4, hashDocument } from "./auth/crypto";
import { revokeResidentSessions } from "./auth/resident-sessions";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { uniqueViolation, UserError } from "./errors";
import { balanceSnapshot, type LotBalanceSnapshot } from "./lot-balance";
import { naturalOrder } from "./lot-order";
import { balanceMessage, UNCONFIRMED } from "./lot-release";
import { assertRole } from "./session";
import { trySealResidentDocument } from "./crypto/pii";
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

/**
 * Lotes que se pueden asignar: del proyecto de la sesión y sin residente. Casi
 * siempre disponibles; también los vendidos que quedaron sin residente (datos
 * viejos), para poder corregirlos.
 */
export async function listFreeLots(db: Db, session: ProjectSession): Promise<FreeLot[]> {
  assertRole(session, WRITE_ROLES);
  return db
    .select({ id: lots.id, blockNumber: lots.blockNumber, lotNumber: lots.lotNumber })
    .from(lots)
    .where(freeLotsOf(db, session.projectId))
    .orderBy(...naturalOrder);
}

/** Lotes del proyecto sin residente: la única definición de "lote que se puede asignar". */
function freeLotsOf(db: Db, projectId: string): SQL | undefined {
  return and(
    eq(lots.projectId, projectId),
    notExists(
      db
        .select({ one: sql`1` })
        .from(lotResidents)
        .where(and(eq(lotResidents.projectId, lots.projectId), eq(lotResidents.lotId, lots.id))),
    ),
  );
}

/** Máximo de resultados de los buscadores del panel. */
export const SEARCH_LIMIT = 20;
export type SearchPage<T> = { items: T[]; more: boolean };

/** Texto de un buscador: corto, para que nadie mande consultas enormes. */
const searchQuerySchema = z.string().trim().max(60, "La búsqueda es demasiado larga.");

/** Escapa `%`, `_` y la barra invertida: lo que escribe la persona se busca tal cual. */
const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/** Pide uno de más para saber si hay más resultados que los que se muestran. */
function pageOf<T>(rows: T[]): SearchPage<T> {
  return { items: rows.slice(0, SEARCH_LIMIT), more: rows.length > SEARCH_LIMIT };
}

/**
 * Residente en un buscador: nombre, últimos 4 dígitos y sus lotes (`4-12`),
 * para distinguir homónimos. Nada más de la cédula.
 */
export type ResidentSearchResult = { id: string; fullName: string; documentLast4: string; lots: string[] };

/**
 * Busca residentes activos del proyecto de la sesión: por los últimos dígitos
 * de la cédula (si escribe solo números) o por nombre, con las palabras en
 * cualquier orden (la intercalación ignora mayúsculas y tildes). Lo que se
 * busca no se registra en ningún log.
 */
export async function searchResidents(
  db: Db,
  session: ProjectSession,
  rawQuery: unknown,
): Promise<SearchPage<ResidentSearchResult>> {
  assertRole(session, WRITE_ROLES);
  const query = searchQuerySchema.parse(rawQuery);
  const { projectId } = session;
  const conditions = [eq(residents.projectId, projectId), isNull(residents.deletedAt)];
  // Con la cédula escrita completa (o con puntos) solo se usan sus últimos 4 dígitos.
  const term = residentSearchTerm(query);
  if (/^\d+$/.test(term)) {
    conditions.push(sql`right(${residents.documentLast4}, ${term.length}) = ${term}`);
  } else {
    for (const word of term.split(/\s+/).filter(Boolean)) {
      conditions.push(like(residents.fullName, `%${escapeLike(word)}%`));
    }
  }
  const people = await db
    .select({ id: residents.id, fullName: residents.fullName, documentLast4: residents.documentLast4 })
    .from(residents)
    .where(and(...conditions))
    .orderBy(asc(residents.fullName), asc(residents.id))
    .limit(SEARCH_LIMIT + 1);
  const page = pageOf(people);
  const held = await lotsOf(db, projectId, page.items.map((p) => p.id));
  return {
    more: page.more,
    items: page.items.map((p) => ({
      ...p,
      lots: (held.get(p.id) ?? []).map((l) => `${l.blockNumber}-${l.lotNumber}`),
    })),
  };
}

/** Palabras que la persona puede escribir y no son parte del número: «mz 4 lote 12». */
const LOT_WORDS = new Set(["MZ", "MANZANA", "LT", "LOTE"]);

/**
 * Busca lotes sin residente del proyecto de la sesión (los mismos de
 * `listFreeLots`): «4-12» o «4 12» (manzana 4, lotes que empiezan por 12) o
 * «4» (manzanas que empiezan por 4), en orden natural.
 */
export async function searchFreeLots(db: Db, session: ProjectSession, rawQuery: unknown): Promise<SearchPage<FreeLot>> {
  assertRole(session, WRITE_ROLES);
  const query = searchQuerySchema.parse(rawQuery).toUpperCase();
  const parts = query
    .split(/[\s\-/.,·]+/)
    .filter((p) => p !== "" && !LOT_WORDS.has(p))
    .map((p) => p.replace(/^0+(?=.)/, ""));
  // Otros signos (p. ej. % o _) o más de dos números: no hay lote que coincida.
  if (parts.length > 2 || parts.some((p) => !/^[0-9A-Z]+$/.test(p))) return { items: [], more: false };
  const [block, lot] = parts;
  const conditions = [freeLotsOf(db, session.projectId)];
  if (block !== undefined && lot !== undefined) {
    conditions.push(eq(lots.blockNumber, block), like(lots.lotNumber, `${escapeLike(lot)}%`));
  } else if (block !== undefined) {
    conditions.push(like(lots.blockNumber, `${escapeLike(block)}%`));
  }
  const rows = await db
    .select({ id: lots.id, blockNumber: lots.blockNumber, lotNumber: lots.lotNumber })
    .from(lots)
    .where(and(...conditions))
    .orderBy(...naturalOrder)
    .limit(SEARCH_LIMIT + 1);
  return pageOf(rows);
}

export const lotLabel = (l: { blockNumber: string; lotNumber: string }) =>
  `La manzana ${l.blockNumber}, lote ${l.lotNumber}`;

const TAKEN = "ya está asignado a otro residente.";
const RACE = `Uno de los lotes ${TAKEN} Alguien lo asignó mientras guardabas: revisa la lista.`;

/**
 * Deja al residente con exactamente los lotes pedidos. Bloquea los lotes que
 * recibe y los que deja (siempre en el mismo orden), comprueba que sean del
 * proyecto y que nadie más los tenga. Los nuevos pasan a vendido (también un
 * vendido que había quedado sin residente) y reciben las cuotas ya generadas
 * para el resto de lotes (`createAssignmentFees`). Los que deja se quedan sin
 * residente (como máximo hay uno por lote) y pasan a disponible, con su saldo
 * en la auditoría. Todo en la transacción de quien llama. Devuelve los lotes
 * que quedaron.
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
  const leaving = current.filter((l) => !ids.includes(l.lotId));
  const lockIds = [...new Set([...ids, ...leaving.map((l) => l.lotId)])];
  const found =
    lockIds.length === 0
      ? []
      : await tx
          .select({ id: lots.id, blockNumber: lots.blockNumber, lotNumber: lots.lotNumber, status: lots.status })
          .from(lots)
          .where(and(eq(lots.projectId, projectId), inArray(lots.id, lockIds)))
          // Siempre en el mismo orden, para que dos cambios a la vez no se bloqueen entre sí.
          .orderBy(asc(lots.id))
          .for("update");
  const byId = new Map(found.map((l) => [l.id, l]));
  const chosen = wanted.map((w) => {
    const lot = byId.get(w.lotId);
    if (!lot) throw new UserError("Uno de los lotes elegidos no existe en este proyecto.", "lots");
    return { ...w, lot };
  });

  const holders =
    ids.length === 0
      ? []
      : await tx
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
  for (const { lot } of chosen) {
    if (taken.has(lot.id)) throw new UserError(`${lotLabel(lot)} ${TAKEN}`, "lots");
  }

  // Con los lotes bloqueados: solo se liberan los que aún son suyos (otro pudo reemplazarlo).
  const stillHeld =
    leaving.length === 0
      ? new Set<string>()
      : new Set(
          (
            await tx
              .select({ lotId: lotResidents.lotId })
              .from(lotResidents)
              .where(
                and(
                  eq(lotResidents.projectId, projectId),
                  eq(lotResidents.residentId, residentId),
                  inArray(lotResidents.lotId, leaving.map((l) => l.lotId)),
                ),
              )
          ).map((h) => h.lotId),
        );
  const removed = leaving.filter((l) => stillHeld.has(l.lotId));
  const owned = new Set(current.map((l) => l.lotId));
  const added = chosen.filter((c) => !owned.has(c.lotId));
  const changed = chosen.filter((c) => {
    const before = current.find((l) => l.lotId === c.lotId);
    return before !== undefined && before.relation !== c.relation;
  });

  const balances = new Map<string, LotBalanceSnapshot>();
  for (const l of removed) balances.set(l.lotId, await balanceSnapshot(tx, projectId, l.lotId, feeOptions.today));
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
    // Era su único residente (como máximo hay uno por lote): un vendido sin residente no puede quedar.
    await tx
      .update(lots)
      .set({ status: "available" })
      .where(and(eq(lots.projectId, projectId), inArray(lots.id, removedIds)));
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
      before: {
        status: byId.get(l.lotId)?.status,
        residentId,
        relation: l.relation,
        // Saldo al momento de quitarlo; sigue en el lote.
        balance: balances.get(l.lotId),
        balanceAsOf: feeOptions.today,
      },
      after: { status: "available", residentId: null },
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

/**
 * Elecciones del formulario para las cuotas del mes en curso de los lotes nuevos:
 * la misma para todos los lotes, la ordinaria y la de cada extraordinaria.
 */
export const feeChoices = (now: Date, currentFee?: CurrentFeeChoice, extraFees?: ExtraFeeChoices): AssignmentFeeOptions => ({
  today: toBogotaDay(now),
  currentFee: () => currentFee,
  extraordinaryFee: (_lotId, definitionId) => extraFees?.[definitionId],
});

const PORTAL_ONLY = "El medio “Portal del residente” solo lo registra el propio residente al ingresar.";

/**
 * Alta del residente con sus lotes, en la transacción de quien llama (el
 * formulario de Residentes o el de Lotes). Devuelve su id.
 */
export async function createResidentInTx(
  tx: Db,
  { session, secret, now }: Omit<Deps, "db">,
  input: CreateResidentInput,
  currentFee?: CurrentFeeChoice,
  extraFees?: ExtraFeeChoices,
): Promise<string> {
  assertRole(session, WRITE_ROLES);
  if (input.consentChannel === "portal") throw new UserError(PORTAL_ONLY, "consentChannel");
  const { projectId } = session;
  const consentAt = consentInstant(input.consentDate, now);
  // Id generado aquí: MariaDB no tiene `returning` en Drizzle.
  const created = { id: crypto.randomUUID() };
  await tx.insert(residents).values({
    id: created.id,
    projectId,
    fullName: input.fullName,
    documentHash: hashDocument(secret, input.cedula),
    documentLast4: documentLast4(input.cedula),
    documentEncrypted: trySealResidentDocument({ projectId, residentId: created.id }, input.cedula),
    phone: input.phone,
    email: input.email,
    dataConsentAt: consentAt,
    dataConsentVersion: ADMIN_CONSENT_VERSION,
    dataConsentChannel: input.consentChannel,
  });
  const assigned = await syncResidentLots(tx, session, created.id, input.lots, [], feeChoices(now, currentFee, extraFees));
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
}

export async function createResident(
  { db, session, secret, now }: Deps,
  input: CreateResidentInput,
  currentFee?: CurrentFeeChoice,
  extraFees?: ExtraFeeChoices,
): Promise<string> {
  assertRole(session, WRITE_ROLES);
  if (input.consentChannel === "portal") throw new UserError(PORTAL_ONLY, "consentChannel");
  return rejectDuplicate(() =>
    inTransaction(db, (tx) => createResidentInTx(tx, { session, secret, now }, input, currentFee, extraFees)),
  );
}

const NOT_ACTIVE = "El residente elegido no existe en este proyecto.";

/** Bloquea al residente activo del proyecto. Lanza `UserError` si no existe, es de otro proyecto o está dado de baja. */
export async function lockActiveResident(tx: Db, projectId: string, residentId: string): Promise<{ fullName: string }> {
  const [resident] = await tx
    .select({ fullName: residents.fullName })
    .from(residents)
    .where(and(eq(residents.id, residentId), eq(residents.projectId, projectId), isNull(residents.deletedAt)))
    .for("update");
  if (!resident) throw new UserError(NOT_ACTIVE, "residentId");
  return resident;
}

/**
 * Agrega un lote a los que ya tiene un residente activo del proyecto (desde
 * el formulario de Lotes), en la transacción de quien llama: el lote pasa a
 * vendido y queda auditado, también en el residente.
 */
export async function addLotToResident(
  tx: Db,
  session: ProjectSession,
  residentId: string,
  lot: WantedLot,
  feeOptions: AssignmentFeeOptions,
): Promise<void> {
  assertRole(session, WRITE_ROLES);
  const { projectId } = session;
  const { fullName } = await lockActiveResident(tx, projectId, residentId);
  const current = (await lotsOf(tx, projectId, [residentId])).get(residentId) ?? [];
  if (current.some((l) => l.lotId === lot.lotId)) return;
  const wanted = [...current.map((l) => ({ lotId: l.lotId, relation: l.relation })), lot];
  const assigned = await syncResidentLots(tx, session, residentId, wanted, current, feeOptions);
  await recordAudit(tx, session, {
    projectId,
    action: "resident.updated",
    entityType: "resident",
    entityId: residentId,
    before: { fullName, lots: lotLabels(current) },
    after: { fullName, lots: lotLabels(assigned) },
  });
}

/** Aviso de los lotes que el residente deja: quedan sin residente y pasan a disponible, con su saldo. */
export const RELEASE_NOTICE = "release";

/** Avisos de una edición del residente, sin escribir nada: los lotes que pasarán a disponible y su saldo. */
export async function previewResidentUpdate(
  db: Db,
  session: ProjectSession,
  residentId: string,
  input: Pick<UpdateResidentInput, "lots">,
  asOf: string,
): Promise<ReviewNotice[]> {
  assertRole(session, WRITE_ROLES);
  const { projectId } = session;
  const [resident] = await db
    .select({ id: residents.id })
    .from(residents)
    .where(and(eq(residents.id, residentId), eq(residents.projectId, projectId), isNull(residents.deletedAt)));
  if (!resident) throw new UserError(NOT_FOUND);
  const held = (await lotsOf(db, projectId, [residentId])).get(residentId) ?? [];
  const leaving = held.filter((l) => !input.lots.some((w) => w.lotId === l.lotId));
  const notices: ReviewNotice[] = [];
  for (const l of leaving) {
    const balance = balanceMessage(await balanceSnapshot(db, projectId, l.lotId, asOf));
    notices.push({
      kind: RELEASE_NOTICE,
      message: `${lotLabel(l)} quedará sin residente y pasará a disponible.${balance ? ` ${balance}` : ""}`,
    });
  }
  return notices;
}

export async function updateResident(
  { db, session, secret, now }: Deps,
  residentId: string,
  input: UpdateResidentInput,
  currentFee?: CurrentFeeChoice,
  /** Avisos confirmados: dejar un lote (pasa a disponible) exige `release`. */
  accepted: readonly string[] = [],
  extraFees?: ExtraFeeChoices,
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
      const leaves = currentLots.some((l) => !input.lots.some((w) => w.lotId === l.lotId));
      if (leaves && !accepted.includes(RELEASE_NOTICE)) throw new UserError(UNCONFIRMED);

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
          // Cédula nueva: se cifra la nueva (o queda vacía si no hay llave, nunca la anterior).
          documentEncrypted: input.cedula
            ? trySealResidentDocument({ projectId, residentId }, input.cedula)
            : current.documentEncrypted,
        })
        .where(where);
      const assigned = await syncResidentLots(
        tx,
        session,
        residentId,
        input.lots,
        currentLots,
        feeChoices(now, currentFee, extraFees),
      );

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

export type DeletionLot = {
  lotId: string;
  blockNumber: string;
  lotNumber: string;
  balance: LotBalanceSnapshot;
};
export type ResidentDeletionPreview = { fullName: string; lots: DeletionLot[] };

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
  extraFees?: ExtraFeeChoices,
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
      const assigned = await syncResidentLots(tx, session, residentId, wanted, [], feeChoices(now, currentFee, extraFees));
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
