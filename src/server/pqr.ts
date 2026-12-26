import "server-only";

import { and, asc, count, desc, eq, gte, inArray, isNull, lt, max, ne, or, type SQL, sql } from "drizzle-orm";

import { PAGE_SIZE } from "@/config/lots";
import {
  PQR_DAILY_MESSAGES,
  PQR_DAILY_REQUESTS,
  PQR_DEFAULT_RESPONSE_DAYS,
  type PqrStatus,
  type PqrType,
} from "@/config/pqr";
import { STAFF_ROLES, WRITE_ROLES } from "@/config/roles";
import { lotResidents, lots, pqrAttachments, pqrMessages, pqrRequests, pqrSettings, projects, residents, users } from "@/db/schema";
import { toBogotaDay } from "@/lib/dates";
import { type PqrCreateInput, type PqrFilters, parsePqrSearch } from "@/lib/validation/pqr";

import { type AuditActor, recordAudit } from "./audit";
import type { ResidentSession } from "./auth/resident-session";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { UserError } from "./errors";
import { cleanPhotos } from "./pqr-photos";
import { assertRole } from "./session";
import { inTransaction } from "./transaction";

/**
 * PQR (peticiones, quejas y reclamos), sección «PQR».
 *
 * - El residente crea una PQR para el lote de su sesión; solo ve las suyas (de
 *   su lote y suyas: otro residente del mismo lote no las ve). Si deja el lote o
 *   se da de baja, ya no las ve en el portal; en el panel siguen, con un aviso.
 * - Estados: recibida → en trámite (la administración) → respondida (cada
 *   respuesta) → en trámite (si el residente vuelve a escribir) … → cerrada (solo
 *   la administración y con al menos una respuesta; no se reabre ni admite mensajes).
 * - Plazo: días calendario de Bogotá sin contar el de creación; el último día
 *   cuenta entero. La fecha límite se guarda al crear; la cumple la primera
 *   respuesta. «Vencida» se calcula al consultar (no es un estado ni una tarea).
 * - Las notas internas nunca salen hacia el portal: se filtran en la consulta.
 * - `audit_log`: solo identificadores, tipo y estados; nunca el asunto, los
 *   textos, los nombres ni las fotos.
 */

/** Lo que ve el residente si la PQR no es suya, no existe o ya dejó el lote. */
export const PQR_NOT_FOUND = "La PQR no existe.";
const RESIDENT_UNAVAILABLE = "Las PQR no están disponibles en este momento. Comunícate con la administración.";

// ——— Reglas (funciones puras) ———

const addDays = (day: string, days: number) => {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, date + days)).toISOString().slice(0, 10);
};

/**
 * Fecha límite: el día de creación en Bogotá más `responseDays` días calendario
 * (el de creación no cuenta). Ese último día cuenta entero.
 */
export function pqrDueOn(createdAt: Date, responseDays: number): string {
  return addDays(toBogotaDay(createdAt), responseDays);
}

/** Vencida: sin respuesta, abierta y con la fecha límite ya pasada (`today`, en Bogotá). */
export function isPqrOverdue(p: { status: PqrStatus; answeredAt: Date | null; dueOn: string }, today: string): boolean {
  return p.answeredAt === null && p.status !== "closed" && p.dueOn < today;
}

/**
 * Inicio del día `day` de Bogotá en UTC. Colombia no tiene horario de verano:
 * siempre UTC−5.
 */
export function bogotaDayStart(day: string): Date {
  return new Date(`${day}T05:00:00.000Z`);
}

export type PqrEvent = "start" | "staff_reply" | "note" | "resident_reply" | "close";

/**
 * Estado siguiente de una PQR ante un evento, o `UserError` si no se permite.
 * `answered`: ya tiene al menos una respuesta de la administración.
 */
export function nextPqrStatus(current: PqrStatus, answered: boolean, event: PqrEvent): PqrStatus {
  if (current === "closed") throw new UserError("La PQR está cerrada: no admite cambios ni mensajes. Si hace falta, crea otra.");
  switch (event) {
    case "start":
      if (current !== "received") throw new UserError("Solo una PQR recibida pasa a «En trámite».");
      return "in_progress";
    case "staff_reply":
      return "answered";
    case "note":
      return current;
    case "resident_reply":
      return current === "answered" ? "in_progress" : current;
    case "close":
      if (!answered) throw new UserError("Responde la PQR antes de cerrarla.");
      return "closed";
  }
}

// ——— Consultas comunes ———

async function responseDaysOf(db: Db, projectId: string): Promise<number> {
  const [row] = await db.select({ days: pqrSettings.responseDays }).from(pqrSettings).where(eq(pqrSettings.projectId, projectId));
  return row?.days ?? PQR_DEFAULT_RESPONSE_DAYS;
}

/** El residente de la sesión sigue activo y sigue siendo el del lote de la sesión. */
async function holdsLot(db: Db, session: ResidentSession): Promise<boolean> {
  const [row] = await db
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
  return row !== undefined;
}

/** PQR del residente y el lote de la sesión. */
const ownedBy = (session: ResidentSession) =>
  and(
    eq(pqrRequests.projectId, session.projectId),
    eq(pqrRequests.residentId, session.residentId),
    eq(pqrRequests.lotId, session.lotId),
  );

const isUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

/** Bloquea al residente: sus creaciones y mensajes del día se cuentan sin carreras. */
async function lockResident(tx: Db, session: ResidentSession): Promise<void> {
  await tx
    .select({ id: residents.id })
    .from(residents)
    .where(and(eq(residents.projectId, session.projectId), eq(residents.id, session.residentId)))
    .for("update");
}

// ——— Portal ———

export type CreatedPqr = { id: string; number: number; dueOn: string };

/**
 * Crea la PQR del lote y el residente de la sesión: la PQR, su primer mensaje
 * (la descripción) y sus fotos (ya validadas y sin metadatos), en una sola
 * transacción. El número sale con el proyecto bloqueado: sin huecos ni repetidos.
 */
export async function createResidentPqr(
  db: Db,
  session: ResidentSession,
  input: PqrCreateInput,
  photos: readonly Buffer[],
  now: Date = new Date(),
): Promise<CreatedPqr> {
  assertRole(session, ["residente"]);
  const clean = cleanPhotos(photos);
  return inTransaction(db, async (tx) => {
    await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, session.projectId)).for("update");
    await lockResident(tx, session);
    if (!(await holdsLot(tx, session))) throw new UserError(RESIDENT_UNAVAILABLE);

    const [today] = await tx
      .select({ total: count() })
      .from(pqrRequests)
      .where(
        and(
          eq(pqrRequests.projectId, session.projectId),
          eq(pqrRequests.residentId, session.residentId),
          gte(pqrRequests.createdAt, bogotaDayStart(toBogotaDay(now))),
        ),
      );
    if ((today?.total ?? 0) >= PQR_DAILY_REQUESTS) {
      throw new UserError(`Puedes crear máximo ${PQR_DAILY_REQUESTS} PQR al día. Inténtalo de nuevo mañana.`);
    }

    const responseDays = await responseDaysOf(tx, session.projectId);
    const [last] = await tx
      .select({ number: max(pqrRequests.number) })
      .from(pqrRequests)
      .where(eq(pqrRequests.projectId, session.projectId));
    const request = { id: crypto.randomUUID(), number: (last?.number ?? 0) + 1, dueOn: pqrDueOn(now, responseDays) };
    await tx.insert(pqrRequests).values({
      ...request,
      projectId: session.projectId,
      lotId: session.lotId,
      residentId: session.residentId,
      type: input.type,
      subject: input.subject,
      responseDays,
      createdAt: now,
      statusChangedAt: now,
    });
    const messageId = crypto.randomUUID();
    await tx.insert(pqrMessages).values({
      id: messageId,
      projectId: session.projectId,
      requestId: request.id,
      author: "resident",
      residentId: session.residentId,
      visibility: "public",
      body: input.description,
      createdAt: now,
    });
    const attachmentIds = clean.map(() => crypto.randomUUID());
    if (clean.length > 0) {
      await tx.insert(pqrAttachments).values(
        clean.map((photo, i) => ({
          id: attachmentIds[i],
          projectId: session.projectId,
          requestId: request.id,
          position: i + 1,
          jpeg: photo.jpeg,
          width: photo.width,
          height: photo.height,
          createdAt: now,
        })),
      );
    }
    await recordAudit(tx, residentActor(session), {
      projectId: session.projectId,
      action: "pqr.created",
      entityType: "pqr_request",
      entityId: request.id,
      after: {
        number: request.number,
        type: input.type,
        status: "received",
        lotId: session.lotId,
        residentId: session.residentId,
        dueOn: request.dueOn,
        messageId,
        attachmentIds,
      },
    });
    return request;
  });
}

const residentActor = (session: ResidentSession): AuditActor => ({ role: "residente", residentId: session.residentId });

export type ResidentPqrItem = {
  id: string;
  number: number;
  type: PqrType;
  subject: string;
  status: PqrStatus;
  dueOn: string;
  createdAt: Date;
};

/** Cuántas PQR muestra el portal (las más recientes). */
export const RESIDENT_LIST_LIMIT = 100;

/** Portal: las PQR del residente y el lote de la sesión, de la más reciente a la más antigua. */
export async function listResidentPqrs(db: Db, session: ResidentSession): Promise<ResidentPqrItem[]> {
  assertRole(session, ["residente"]);
  if (!(await holdsLot(db, session))) return [];
  return db
    .select({
      id: pqrRequests.id,
      number: pqrRequests.number,
      type: pqrRequests.type,
      subject: pqrRequests.subject,
      status: pqrRequests.status,
      dueOn: pqrRequests.dueOn,
      createdAt: pqrRequests.createdAt,
    })
    .from(pqrRequests)
    .where(ownedBy(session))
    .orderBy(desc(pqrRequests.number))
    .limit(RESIDENT_LIST_LIMIT);
}

/** Mensaje tal como lo ve el residente: sin notas internas ni el nombre de quien responde. */
export type ResidentPqrMessage = { id: string; author: "resident" | "staff"; body: string; createdAt: Date };

export type ResidentPqrDetail = ResidentPqrItem & {
  messages: ResidentPqrMessage[];
  photos: { id: string; position: number; width: number; height: number }[];
};

/** Portal: una PQR del residente y el lote de la sesión, o null (ajena, inexistente o ya sin el lote). */
export async function getResidentPqr(db: Db, session: ResidentSession, requestId: string): Promise<ResidentPqrDetail | null> {
  assertRole(session, ["residente"]);
  if (!isUuid(requestId) || !(await holdsLot(db, session))) return null;
  const [request] = await db
    .select({
      id: pqrRequests.id,
      number: pqrRequests.number,
      type: pqrRequests.type,
      subject: pqrRequests.subject,
      status: pqrRequests.status,
      dueOn: pqrRequests.dueOn,
      createdAt: pqrRequests.createdAt,
    })
    .from(pqrRequests)
    .where(and(ownedBy(session), eq(pqrRequests.id, requestId)));
  if (!request) return null;
  const [messages, photos] = await Promise.all([
    db
      // Solo lo público, filtrado en la base: una nota interna nunca sale de aquí.
      .select({ id: pqrMessages.id, author: pqrMessages.author, body: pqrMessages.body, createdAt: pqrMessages.createdAt })
      .from(pqrMessages)
      .where(
        and(
          eq(pqrMessages.projectId, session.projectId),
          eq(pqrMessages.requestId, request.id),
          eq(pqrMessages.visibility, "public"),
        ),
      )
      .orderBy(asc(pqrMessages.createdAt), asc(pqrMessages.id)),
    photosOf(db, session.projectId, request.id),
  ]);
  return { ...request, messages, photos };
}

function photosOf(db: Db, projectId: string, requestId: string) {
  return db
    .select({ id: pqrAttachments.id, position: pqrAttachments.position, width: pqrAttachments.width, height: pqrAttachments.height })
    .from(pqrAttachments)
    .where(and(eq(pqrAttachments.projectId, projectId), eq(pqrAttachments.requestId, requestId)))
    .orderBy(asc(pqrAttachments.position));
}

/**
 * Portal: el residente vuelve a escribir en su PQR. Tras una respuesta, la PQR
 * pasa a «En trámite». Máximo `PQR_DAILY_MESSAGES` mensajes al día (sin contar
 * la descripción con que se crea cada PQR, que tiene su propio límite).
 */
export async function replyAsResident(
  db: Db,
  session: ResidentSession,
  requestId: string,
  body: string,
  now: Date = new Date(),
): Promise<{ status: PqrStatus }> {
  assertRole(session, ["residente"]);
  if (!isUuid(requestId)) throw new UserError(PQR_NOT_FOUND);
  return inTransaction(db, async (tx) => {
    await lockResident(tx, session);
    if (!(await holdsLot(tx, session))) throw new UserError(PQR_NOT_FOUND);
    const [request] = await tx
      .select({ id: pqrRequests.id, status: pqrRequests.status, answeredAt: pqrRequests.answeredAt })
      .from(pqrRequests)
      .where(and(ownedBy(session), eq(pqrRequests.id, requestId)))
      .for("update");
    if (!request) throw new UserError(PQR_NOT_FOUND);

    const since = bogotaDayStart(toBogotaDay(now));
    const scope = and(eq(pqrMessages.projectId, session.projectId), eq(pqrMessages.residentId, session.residentId), gte(pqrMessages.createdAt, since));
    const [[messages], [created]] = await Promise.all([
      tx.select({ total: count() }).from(pqrMessages).where(scope),
      tx
        .select({ total: count() })
        .from(pqrRequests)
        .where(and(eq(pqrRequests.projectId, session.projectId), eq(pqrRequests.residentId, session.residentId), gte(pqrRequests.createdAt, since))),
    ]);
    if ((messages?.total ?? 0) - (created?.total ?? 0) >= PQR_DAILY_MESSAGES) {
      throw new UserError(`Puedes enviar máximo ${PQR_DAILY_MESSAGES} mensajes al día. Inténtalo de nuevo mañana.`);
    }

    const status = nextPqrStatus(request.status, request.answeredAt !== null, "resident_reply");
    const messageId = crypto.randomUUID();
    await tx.insert(pqrMessages).values({
      id: messageId,
      projectId: session.projectId,
      requestId: request.id,
      author: "resident",
      residentId: session.residentId,
      visibility: "public",
      body,
      createdAt: now,
    });
    if (status !== request.status) {
      await tx
        .update(pqrRequests)
        .set({ status, statusChangedAt: now })
        .where(and(eq(pqrRequests.projectId, session.projectId), eq(pqrRequests.id, request.id)));
    }
    await recordAudit(tx, residentActor(session), {
      projectId: session.projectId,
      action: "pqr.resident_replied",
      entityType: "pqr_request",
      entityId: request.id,
      before: { status: request.status },
      after: { status, messageId },
    });
    return { status };
  });
}

/** Portal: una foto de una PQR del residente y el lote de la sesión, o null (lo ajeno es igual que lo inexistente). */
export async function residentPhoto(db: Db, session: ResidentSession, requestId: string, photoId: string): Promise<Buffer | null> {
  assertRole(session, ["residente"]);
  if (!isUuid(requestId) || !isUuid(photoId) || !(await holdsLot(db, session))) return null;
  const [row] = await db
    .select({ jpeg: pqrAttachments.jpeg })
    .from(pqrAttachments)
    .innerJoin(pqrRequests, and(eq(pqrRequests.projectId, pqrAttachments.projectId), eq(pqrRequests.id, pqrAttachments.requestId)))
    .where(and(ownedBy(session), eq(pqrRequests.id, requestId), eq(pqrAttachments.id, photoId)));
  return row ? Buffer.from(row.jpeg) : null;
}

// ——— Panel ———

export type PqrSettingsView = { responseDays: number; isDefault: boolean };

/** Panel: plazo de respuesta del proyecto (15 días si nunca se cambió). Todos los roles del panel. */
export async function getPqrSettings(db: Db, session: ProjectSession): Promise<PqrSettingsView> {
  assertRole(session, STAFF_ROLES);
  const [row] = await db.select({ days: pqrSettings.responseDays }).from(pqrSettings).where(eq(pqrSettings.projectId, session.projectId));
  return row ? { responseDays: row.days, isDefault: false } : { responseDays: PQR_DEFAULT_RESPONSE_DAYS, isDefault: true };
}

/** Panel: cambia el plazo de respuesta. Solo afecta a las PQR que se creen después. */
export async function savePqrSettings(db: Db, session: ProjectSession, responseDays: number): Promise<void> {
  assertRole(session, WRITE_ROLES);
  await inTransaction(db, async (tx) => {
    await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, session.projectId)).for("update");
    const before = await responseDaysOf(tx, session.projectId);
    await tx
      .insert(pqrSettings)
      .values({ projectId: session.projectId, responseDays, updatedBy: session.authUserId })
      .onDuplicateKeyUpdate({ set: { responseDays, updatedBy: session.authUserId, updatedAt: sql`utc_timestamp(3)` } });
    await recordAudit(tx, { authUserId: session.authUserId }, {
      projectId: session.projectId,
      action: "pqr_settings.changed",
      entityType: "pqr_settings",
      entityId: session.projectId,
      before: { responseDays: before },
      after: { responseDays },
    });
  });
}

export type StaffPqrItem = {
  id: string;
  number: number;
  type: PqrType;
  subject: string;
  status: PqrStatus;
  dueOn: string;
  createdAt: Date;
  answeredAt: Date | null;
  blockNumber: string;
  lotNumber: string;
  overdue: boolean;
  /** El residente ya no es el del lote o se dio de baja: ya no la ve en el portal. */
  residentLeft: boolean;
};

/** Abierta y sin ninguna respuesta. */
const unanswered = and(isNull(pqrRequests.answeredAt), ne(pqrRequests.status, "closed"));

function searchCondition(q: string | undefined): SQL | undefined {
  if (!q) return undefined;
  const search = parsePqrSearch(q);
  if ("none" in search) return sql`false`;
  if ("number" in search) {
    return search.lotNumber === null
      ? eq(pqrRequests.number, search.number)
      : or(eq(pqrRequests.number, search.number), eq(lots.lotNumber, search.lotNumber));
  }
  return and(eq(lots.blockNumber, search.blockNumber), eq(lots.lotNumber, search.lotNumber));
}

/** El residente de la PQR sigue activo y en el lote (subconsulta para la lista y el detalle). */
const residentStillThere = sql<number>`exists (
  select 1 from ${lotResidents}
  inner join ${residents} on ${residents.projectId} = ${lotResidents.projectId} and ${residents.id} = ${lotResidents.residentId}
  where ${lotResidents.projectId} = ${pqrRequests.projectId} and ${lotResidents.lotId} = ${pqrRequests.lotId}
    and ${lotResidents.residentId} = ${pqrRequests.residentId} and ${residents.deletedAt} is null)`;

/**
 * Panel: PQR del proyecto, paginadas. Primero las sin respuesta, de la más
 * vencida a la más próxima a vencer; después las respondidas abiertas y al final
 * las cerradas, de la más reciente a la más antigua. Todos los roles del panel.
 */
export async function listStaffPqrs(
  db: Db,
  session: ProjectSession,
  filters: PqrFilters,
  today: string,
): Promise<{ rows: StaffPqrItem[]; total: number; page: number; pages: number }> {
  assertRole(session, STAFF_ROLES);
  const where = and(
    eq(pqrRequests.projectId, session.projectId),
    filters.status ? eq(pqrRequests.status, filters.status) : undefined,
    filters.type ? eq(pqrRequests.type, filters.type) : undefined,
    filters.overdue ? and(unanswered, lt(pqrRequests.dueOn, today)) : undefined,
    searchCondition(filters.q),
  );
  const [totals] = await db
    .select({ total: count() })
    .from(pqrRequests)
    .innerJoin(lots, and(eq(lots.projectId, pqrRequests.projectId), eq(lots.id, pqrRequests.lotId)))
    .where(where);
  const total = totals?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(filters.page, pages);
  const rows = await db
    .select({
      id: pqrRequests.id,
      number: pqrRequests.number,
      type: pqrRequests.type,
      subject: pqrRequests.subject,
      status: pqrRequests.status,
      dueOn: pqrRequests.dueOn,
      createdAt: pqrRequests.createdAt,
      answeredAt: pqrRequests.answeredAt,
      blockNumber: lots.blockNumber,
      lotNumber: lots.lotNumber,
      stillThere: residentStillThere,
    })
    .from(pqrRequests)
    .innerJoin(lots, and(eq(lots.projectId, pqrRequests.projectId), eq(lots.id, pqrRequests.lotId)))
    .where(where)
    .orderBy(
      sql`case when ${pqrRequests.answeredAt} is null and ${pqrRequests.status} <> 'closed' then 0
               when ${pqrRequests.status} <> 'closed' then 1 else 2 end`,
      sql`case when ${pqrRequests.status} <> 'closed' then ${pqrRequests.dueOn} end`,
      desc(pqrRequests.number),
    )
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);
  return {
    rows: rows.map(({ stillThere, ...r }) => ({ ...r, overdue: isPqrOverdue(r, today), residentLeft: !Number(stillThere) })),
    total,
    page,
    pages,
  };
}

export type StaffPqrMessage = {
  id: string;
  author: "resident" | "staff";
  visibility: "public" | "internal";
  /** Nombre de quien escribe (residente o usuario del panel). */
  authorName: string;
  body: string;
  createdAt: Date;
};

export type StaffPqrDetail = StaffPqrItem & {
  residentName: string;
  messages: StaffPqrMessage[];
  photos: { id: string; position: number; width: number; height: number }[];
};

/** Panel: una PQR del proyecto con toda la conversación, notas internas incluidas. Null si no es del proyecto. */
export async function getStaffPqr(db: Db, session: ProjectSession, requestId: string, today: string): Promise<StaffPqrDetail | null> {
  assertRole(session, STAFF_ROLES);
  if (!isUuid(requestId)) return null;
  const [request] = await db
    .select({
      id: pqrRequests.id,
      number: pqrRequests.number,
      type: pqrRequests.type,
      subject: pqrRequests.subject,
      status: pqrRequests.status,
      dueOn: pqrRequests.dueOn,
      createdAt: pqrRequests.createdAt,
      answeredAt: pqrRequests.answeredAt,
      blockNumber: lots.blockNumber,
      lotNumber: lots.lotNumber,
      residentName: residents.fullName,
      stillThere: residentStillThere,
    })
    .from(pqrRequests)
    .innerJoin(lots, and(eq(lots.projectId, pqrRequests.projectId), eq(lots.id, pqrRequests.lotId)))
    .innerJoin(residents, and(eq(residents.projectId, pqrRequests.projectId), eq(residents.id, pqrRequests.residentId)))
    .where(and(eq(pqrRequests.projectId, session.projectId), eq(pqrRequests.id, requestId)));
  if (!request) return null;
  const [messages, photos] = await Promise.all([
    db
      .select({
        id: pqrMessages.id,
        author: pqrMessages.author,
        visibility: pqrMessages.visibility,
        body: pqrMessages.body,
        createdAt: pqrMessages.createdAt,
        staffName: users.name,
      })
      .from(pqrMessages)
      .leftJoin(users, eq(users.id, pqrMessages.userId))
      .where(and(eq(pqrMessages.projectId, session.projectId), eq(pqrMessages.requestId, request.id)))
      .orderBy(asc(pqrMessages.createdAt), asc(pqrMessages.id)),
    photosOf(db, session.projectId, request.id),
  ]);
  const { stillThere, ...rest } = request;
  return {
    ...rest,
    overdue: isPqrOverdue(request, today),
    residentLeft: !Number(stillThere),
    messages: messages.map(({ staffName, ...m }) => ({
      ...m,
      authorName: m.author === "staff" ? (staffName ?? "Administración") : request.residentName,
    })),
    photos,
  };
}

/** Panel: una foto de una PQR del proyecto, o null. Todos los roles del panel. */
export async function staffPhoto(db: Db, session: ProjectSession, requestId: string, photoId: string): Promise<Buffer | null> {
  assertRole(session, STAFF_ROLES);
  if (!isUuid(requestId) || !isUuid(photoId)) return null;
  const [row] = await db
    .select({ jpeg: pqrAttachments.jpeg })
    .from(pqrAttachments)
    .where(
      and(
        eq(pqrAttachments.projectId, session.projectId),
        eq(pqrAttachments.requestId, requestId),
        eq(pqrAttachments.id, photoId),
      ),
    );
  return row ? Buffer.from(row.jpeg) : null;
}

const STAFF_ACTIONS = {
  start: "pqr.started",
  staff_reply: "pqr.answered",
  note: "pqr.noted",
  close: "pqr.closed",
} as const satisfies Partial<Record<PqrEvent, string>>;

type StaffEvent = keyof typeof STAFF_ACTIONS;

/**
 * Cambio de la administración sobre una PQR del proyecto, con la PQR bloqueada:
 * tramitar, responder (público), anotar (interno) o cerrar. Devuelve el estado nuevo.
 */
async function staffChange(
  db: Db,
  session: ProjectSession,
  requestId: string,
  event: StaffEvent,
  body: string | null,
  now: Date,
): Promise<{ status: PqrStatus }> {
  assertRole(session, WRITE_ROLES);
  if (!isUuid(requestId)) throw new UserError(PQR_NOT_FOUND);
  return inTransaction(db, async (tx) => {
    const where = and(eq(pqrRequests.projectId, session.projectId), eq(pqrRequests.id, requestId));
    const [request] = await tx
      .select({ id: pqrRequests.id, status: pqrRequests.status, answeredAt: pqrRequests.answeredAt })
      .from(pqrRequests)
      .where(where)
      .for("update");
    if (!request) throw new UserError(PQR_NOT_FOUND);
    const status = nextPqrStatus(request.status, request.answeredAt !== null, event);

    let messageId: string | null = null;
    if (body !== null) {
      messageId = crypto.randomUUID();
      await tx.insert(pqrMessages).values({
        id: messageId,
        projectId: session.projectId,
        requestId: request.id,
        author: "staff",
        userId: session.authUserId,
        visibility: event === "note" ? "internal" : "public",
        body,
        createdAt: now,
      });
    }
    const firstAnswer = event === "staff_reply" && request.answeredAt === null;
    if (status !== request.status || firstAnswer) {
      await tx
        .update(pqrRequests)
        .set({
          status,
          ...(status !== request.status ? { statusChangedAt: now } : {}),
          ...(firstAnswer ? { answeredAt: now } : {}),
          ...(event === "close" ? { closedAt: now, closedBy: session.authUserId } : {}),
        })
        .where(where);
    }
    await recordAudit(tx, { authUserId: session.authUserId }, {
      projectId: session.projectId,
      action: STAFF_ACTIONS[event],
      entityType: "pqr_request",
      entityId: request.id,
      before: { status: request.status },
      after: { status, ...(messageId ? { messageId } : {}), ...(firstAnswer ? { firstAnswer: true } : {}) },
    });
    return { status };
  });
}

/** Panel: pasa una PQR recibida a «En trámite». */
export function startPqr(db: Db, session: ProjectSession, requestId: string, now: Date = new Date()) {
  return staffChange(db, session, requestId, "start", null, now);
}

/** Panel: respuesta al residente (la ve en el portal). Deja la PQR en «Respondida». */
export function answerPqr(db: Db, session: ProjectSession, requestId: string, body: string, now: Date = new Date()) {
  return staffChange(db, session, requestId, "staff_reply", body, now);
}

/** Panel: nota interna. El residente nunca la ve. No cambia el estado. */
export function addPqrNote(db: Db, session: ProjectSession, requestId: string, body: string, now: Date = new Date()) {
  return staffChange(db, session, requestId, "note", body, now);
}

/** Panel: cierra la PQR (solo con al menos una respuesta). No se reabre. */
export function closePqr(db: Db, session: ProjectSession, requestId: string, now: Date = new Date()) {
  return staffChange(db, session, requestId, "close", null, now);
}

/**
 * Panel, inicio: PQR esperando respuesta de la administración (recibidas o en
 * trámite) y vencidas (sin ninguna respuesta y con la fecha límite pasada).
 */
export async function getPqrSummary(db: Db, session: ProjectSession, today: string): Promise<{ awaiting: number; overdue: number }> {
  assertRole(session, STAFF_ROLES);
  const [row] = await db
    .select({
      awaiting: sql<number>`coalesce(sum(${pqrRequests.status} in ('received', 'in_progress')), 0)`,
      overdue: sql<number>`coalesce(sum(${pqrRequests.answeredAt} is null and ${pqrRequests.status} <> 'closed' and ${pqrRequests.dueOn} < ${today}), 0)`,
    })
    .from(pqrRequests)
    .where(and(eq(pqrRequests.projectId, session.projectId), inArray(pqrRequests.status, ["received", "in_progress", "answered"])));
  return { awaiting: Number(row?.awaiting ?? 0), overdue: Number(row?.overdue ?? 0) };
}
