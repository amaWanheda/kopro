import "server-only";

import { and, asc, count, desc, eq, inArray, isNotNull, like, lt, max, or, type SQL, sql } from "drizzle-orm";

import { PAGE_SIZE } from "@/config/lots";
import {
  type FrequencyUnit,
  MAINTENANCE_MAX_PHOTOS,
  MAINTENANCE_OPEN_STATUSES,
  type MaintenanceOrigin,
  type MaintenancePhotoStage,
  type MaintenancePlanStatus,
  type MaintenancePriority,
  type MaintenanceStatus,
} from "@/config/maintenance";
import { STAFF_ROLES, WRITE_ROLES } from "@/config/roles";
import { maintenanceNotes, maintenanceOrders, maintenancePhotos, maintenancePlans, pqrRequests, projects, users } from "@/db/schema";
import { toBogotaDay } from "@/lib/dates";
import { addDays, firstOnOrAfter, resumeOn, type Schedule } from "@/lib/maintenance-schedule";
import {
  type MaintenanceFilters,
  type MaintenanceFinishInput,
  type MaintenanceOrderInput,
  type MaintenancePlanInput,
  parseMaintenanceSearch,
} from "@/lib/validation/maintenance";

import { recordAudit } from "./audit";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { UserError } from "./errors";
import { cleanPhotoList } from "./photos";
import { assertRole } from "./session";
import { inTransaction } from "./transaction";

/**
 * Mantenimiento: órdenes de trabajo y mantenimientos preventivos. Solo panel:
 * el residente no ve nada de esta sección (ni las órdenes que vienen de su PQR).
 *
 * - Superadmin y admin gestionan; consejo y contador solo leen. Proyecto y
 *   usuario salen siempre de la sesión.
 * - Estados: pendiente → en curso; terminar o cancelar desde las dos. Una orden
 *   cerrada no cambia ni se reabre (también lo impide un trigger).
 * - «Atrasada» (abierta y con la fecha prevista pasada, en Bogotá) se calcula al
 *   consultar: no es un estado.
 * - Las órdenes preventivas las crea la tarea diaria (`generateMaintenanceOrders`).
 * - `audit_log`: identificadores, estados, prioridad, frecuencia y fechas; nunca
 *   el título, los textos, el lugar ni el encargado (solo los nombres de los
 *   campos que cambiaron).
 * - Sin costos ni pagos: la sección no maneja dinero.
 */

export const ORDER_NOT_FOUND = "La orden de trabajo no existe.";
export const PLAN_NOT_FOUND = "El plan de mantenimiento no existe.";
const PQR_NOT_FOUND = "La PQR no existe.";

const isUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

const OPEN: readonly MaintenanceStatus[] = MAINTENANCE_OPEN_STATUSES;
export const isOpenStatus = (status: MaintenanceStatus) => OPEN.includes(status);

// ——— Reglas (funciones puras) ———

export type MaintenanceEvent = "start" | "finish" | "cancel" | "edit" | "note";

/** Estado siguiente de una orden ante un evento, o `UserError` si no se permite. */
export function nextMaintenanceStatus(current: MaintenanceStatus, event: MaintenanceEvent): MaintenanceStatus {
  if (!isOpenStatus(current)) {
    throw new UserError("La orden está cerrada: ya no cambia ni admite notas. Si hace falta, crea otra.");
  }
  switch (event) {
    case "start":
      if (current !== "pending") throw new UserError("Solo una orden pendiente pasa a «En curso».");
      return "in_progress";
    case "finish":
      return "done";
    case "cancel":
      return "cancelled";
    case "edit":
    case "note":
      return current;
  }
}

/** Atrasada: abierta y con la fecha prevista ya pasada (`today`, en Bogotá). */
export function isMaintenanceOverdue(order: { status: MaintenanceStatus; dueOn: string | null }, today: string): boolean {
  return isOpenStatus(order.status) && order.dueOn !== null && order.dueOn < today;
}

const scheduleOf = (plan: { startOn: string; frequencyEvery: number; frequencyUnit: FrequencyUnit }): Schedule => ({
  startOn: plan.startOn,
  every: plan.frequencyEvery,
  unit: plan.frequencyUnit,
});

// ——— Órdenes ———

const actor = (session: ProjectSession) => ({ authUserId: session.authUserId });

const orderWhere = (projectId: string, orderId: string) =>
  and(eq(maintenanceOrders.projectId, projectId), eq(maintenanceOrders.id, orderId));

/** Siguiente número del proyecto. Llamar con el proyecto bloqueado (`lockProject`). */
async function nextNumber(tx: Db, projectId: string): Promise<number> {
  const [last] = await tx
    .select({ number: max(maintenanceOrders.number) })
    .from(maintenanceOrders)
    .where(eq(maintenanceOrders.projectId, projectId));
  return (last?.number ?? 0) + 1;
}

/** Bloquea el proyecto: la numeración no tiene huecos ni repetidos (como en las PQR). */
async function lockProject(tx: Db, projectId: string): Promise<void> {
  await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for("update");
}

async function insertPhotos(
  tx: Db,
  projectId: string,
  orderId: string,
  stage: MaintenancePhotoStage,
  photos: ReturnType<typeof cleanPhotoList>,
  now: Date,
): Promise<string[]> {
  const ids = photos.map(() => crypto.randomUUID());
  if (photos.length > 0) {
    await tx.insert(maintenancePhotos).values(
      photos.map((photo, i) => ({
        id: ids[i],
        projectId,
        orderId,
        stage,
        position: i + 1,
        jpeg: photo.jpeg,
        width: photo.width,
        height: photo.height,
        createdAt: now,
      })),
    );
  }
  return ids;
}

export type CreatedOrder = { id: string; number: number };

/**
 * Crea una orden correctiva con hasta 3 fotos de «Antes». `pqrId`: la PQR del
 * proyecto de la que nace (la acción solo lo pasa con las dos secciones
 * abiertas). No cambia la PQR ni copia sus textos o fotos.
 */
export async function createMaintenanceOrder(
  db: Db,
  session: ProjectSession,
  input: MaintenanceOrderInput,
  photos: readonly Buffer[],
  options: { pqrId?: string | null; now?: Date } = {},
): Promise<CreatedOrder> {
  assertRole(session, WRITE_ROLES);
  const now = options.now ?? new Date();
  const pqrId = options.pqrId ?? null;
  if (pqrId !== null && !isUuid(pqrId)) throw new UserError(PQR_NOT_FOUND);
  const clean = cleanPhotoList(photos, MAINTENANCE_MAX_PHOTOS);
  return inTransaction(db, async (tx) => {
    await lockProject(tx, session.projectId);
    if (pqrId !== null) {
      const [pqr] = await tx
        .select({ id: pqrRequests.id })
        .from(pqrRequests)
        .where(and(eq(pqrRequests.projectId, session.projectId), eq(pqrRequests.id, pqrId)));
      if (!pqr) throw new UserError(PQR_NOT_FOUND);
    }
    const order = { id: crypto.randomUUID(), number: await nextNumber(tx, session.projectId) };
    await tx.insert(maintenanceOrders).values({
      ...order,
      projectId: session.projectId,
      origin: "corrective",
      pqrId,
      title: input.title,
      description: input.description,
      location: input.location,
      priority: input.priority,
      assignee: input.assignee,
      dueOn: input.dueOn,
      createdBy: session.authUserId,
      createdAt: now,
      updatedAt: now,
    });
    const photoIds = await insertPhotos(tx, session.projectId, order.id, "before", clean, now);
    await recordAudit(tx, actor(session), {
      projectId: session.projectId,
      action: "maintenance_order.created",
      entityType: "maintenance_order",
      entityId: order.id,
      after: { number: order.number, origin: "corrective", status: "pending", priority: input.priority, dueOn: input.dueOn, pqrId, photoIds },
    });
    return order;
  });
}

type LockedOrder = {
  id: string;
  status: MaintenanceStatus;
  origin: MaintenanceOrigin;
  planId: string | null;
  priority: MaintenancePriority;
  dueOn: string | null;
  title: string;
  description: string;
  location: string;
  assignee: string | null;
};

async function lockOrder(tx: Db, session: ProjectSession, orderId: string): Promise<LockedOrder> {
  const [order] = await tx
    .select({
      id: maintenanceOrders.id,
      status: maintenanceOrders.status,
      origin: maintenanceOrders.origin,
      planId: maintenanceOrders.planId,
      priority: maintenanceOrders.priority,
      dueOn: maintenanceOrders.dueOn,
      title: maintenanceOrders.title,
      description: maintenanceOrders.description,
      location: maintenanceOrders.location,
      assignee: maintenanceOrders.assignee,
    })
    .from(maintenanceOrders)
    .where(orderWhere(session.projectId, orderId))
    .for("update");
  if (!order) throw new UserError(ORDER_NOT_FOUND);
  return order;
}

/** Edita los datos de una orden abierta. Número, origen, plan, PQR y autor no cambian. */
export async function updateMaintenanceOrder(
  db: Db,
  session: ProjectSession,
  orderId: string,
  input: MaintenanceOrderInput,
  now: Date = new Date(),
): Promise<void> {
  assertRole(session, WRITE_ROLES);
  if (!isUuid(orderId)) throw new UserError(ORDER_NOT_FOUND);
  await inTransaction(db, async (tx) => {
    const order = await lockOrder(tx, session, orderId);
    nextMaintenanceStatus(order.status, "edit");
    if (order.origin === "preventive" && input.dueOn === null) {
      throw new UserError("Una orden preventiva siempre tiene fecha prevista.", "dueOn");
    }
    const fields = (["title", "description", "location", "priority", "assignee", "dueOn"] as const).filter((f) => order[f] !== input[f]);
    if (fields.length === 0) return;
    await tx
      .update(maintenanceOrders)
      .set({
        title: input.title,
        description: input.description,
        location: input.location,
        priority: input.priority,
        assignee: input.assignee,
        dueOn: input.dueOn,
        updatedAt: now,
      })
      .where(orderWhere(session.projectId, order.id));
    await recordAudit(tx, actor(session), {
      projectId: session.projectId,
      action: "maintenance_order.updated",
      entityType: "maintenance_order",
      entityId: order.id,
      // Solo los nombres de los campos de texto, nunca sus valores.
      before: { status: order.status, priority: order.priority, dueOn: order.dueOn },
      after: { status: order.status, priority: input.priority, dueOn: input.dueOn, fields },
    });
  });
}

/** Pasa una orden pendiente a «En curso». */
export async function startMaintenanceOrder(db: Db, session: ProjectSession, orderId: string, now: Date = new Date()): Promise<void> {
  assertRole(session, WRITE_ROLES);
  if (!isUuid(orderId)) throw new UserError(ORDER_NOT_FOUND);
  await inTransaction(db, async (tx) => {
    const order = await lockOrder(tx, session, orderId);
    const status = nextMaintenanceStatus(order.status, "start");
    await tx.update(maintenanceOrders).set({ status, startedAt: now, updatedAt: now }).where(orderWhere(session.projectId, order.id));
    await recordAudit(tx, actor(session), {
      projectId: session.projectId,
      action: "maintenance_order.started",
      entityType: "maintenance_order",
      entityId: order.id,
      before: { status: order.status },
      after: { status },
    });
  });
}

/**
 * Al cerrarse una orden preventiva, su plan sigue con la próxima fecha futura,
 * sin recuperar las que pasaron mientras la orden estaba abierta. Bloquea el
 * plan (orden → plan; la tarea diaria bloquea plan → proyecto: sin ciclos).
 */
async function advancePlanAfterClose(tx: Db, projectId: string, planId: string, today: string): Promise<string | null> {
  const where = and(eq(maintenancePlans.projectId, projectId), eq(maintenancePlans.id, planId));
  const [plan] = await tx
    .select({
      status: maintenancePlans.status,
      startOn: maintenancePlans.startOn,
      frequencyEvery: maintenancePlans.frequencyEvery,
      frequencyUnit: maintenancePlans.frequencyUnit,
      nextOn: maintenancePlans.nextOn,
    })
    .from(maintenancePlans)
    .where(where)
    .for("update");
  // Un plan archivado ya no crea órdenes ni cambia (trigger).
  if (!plan || plan.status === "archived") return null;
  const nextOn = resumeOn(scheduleOf(plan), today, plan.nextOn);
  if (nextOn !== plan.nextOn) await tx.update(maintenancePlans).set({ nextOn }).where(where);
  return nextOn;
}

/**
 * Termina una orden abierta: qué se hizo, la fecha (no futura, en Bogotá) y
 * hasta 3 fotos de «Después». Las fotos entran antes del cambio de estado: el
 * trigger solo las admite en una orden abierta.
 */
export async function finishMaintenanceOrder(
  db: Db,
  session: ProjectSession,
  orderId: string,
  input: MaintenanceFinishInput,
  photos: readonly Buffer[],
  now: Date = new Date(),
): Promise<void> {
  assertRole(session, WRITE_ROLES);
  if (!isUuid(orderId)) throw new UserError(ORDER_NOT_FOUND);
  const today = toBogotaDay(now);
  if (input.doneOn > today) throw new UserError("La fecha en que se hizo no puede ser futura.", "doneOn");
  const clean = cleanPhotoList(photos, MAINTENANCE_MAX_PHOTOS);
  await inTransaction(db, async (tx) => {
    const order = await lockOrder(tx, session, orderId);
    const status = nextMaintenanceStatus(order.status, "finish");
    const photoIds = await insertPhotos(tx, session.projectId, order.id, "after", clean, now);
    await tx
      .update(maintenanceOrders)
      .set({ status, workDone: input.workDone, doneOn: input.doneOn, closedAt: now, closedBy: session.authUserId, updatedAt: now })
      .where(orderWhere(session.projectId, order.id));
    const planNextOn = order.planId ? await advancePlanAfterClose(tx, session.projectId, order.planId, today) : null;
    await recordAudit(tx, actor(session), {
      projectId: session.projectId,
      action: "maintenance_order.done",
      entityType: "maintenance_order",
      entityId: order.id,
      before: { status: order.status },
      after: { status, doneOn: input.doneOn, photoIds, ...(order.planId ? { planId: order.planId, planNextOn } : {}) },
    });
  });
}

/** Cancela una orden abierta, con un motivo. */
export async function cancelMaintenanceOrder(
  db: Db,
  session: ProjectSession,
  orderId: string,
  reason: string,
  now: Date = new Date(),
): Promise<void> {
  assertRole(session, WRITE_ROLES);
  if (!isUuid(orderId)) throw new UserError(ORDER_NOT_FOUND);
  await inTransaction(db, async (tx) => {
    const order = await lockOrder(tx, session, orderId);
    const status = nextMaintenanceStatus(order.status, "cancel");
    await tx
      .update(maintenanceOrders)
      .set({ status, cancelReason: reason, closedAt: now, closedBy: session.authUserId, updatedAt: now })
      .where(orderWhere(session.projectId, order.id));
    const planNextOn = order.planId ? await advancePlanAfterClose(tx, session.projectId, order.planId, toBogotaDay(now)) : null;
    await recordAudit(tx, actor(session), {
      projectId: session.projectId,
      action: "maintenance_order.cancelled",
      entityType: "maintenance_order",
      entityId: order.id,
      before: { status: order.status },
      after: { status, ...(order.planId ? { planId: order.planId, planNextOn } : {}) },
    });
  });
}

/** Nota de avance en una orden abierta. No se edita ni se borra. */
export async function addMaintenanceNote(db: Db, session: ProjectSession, orderId: string, body: string, now: Date = new Date()): Promise<void> {
  assertRole(session, WRITE_ROLES);
  if (!isUuid(orderId)) throw new UserError(ORDER_NOT_FOUND);
  await inTransaction(db, async (tx) => {
    const order = await lockOrder(tx, session, orderId);
    nextMaintenanceStatus(order.status, "note");
    const noteId = crypto.randomUUID();
    await tx.insert(maintenanceNotes).values({
      id: noteId,
      projectId: session.projectId,
      orderId: order.id,
      body,
      createdBy: session.authUserId,
      createdAt: now,
    });
    await recordAudit(tx, actor(session), {
      projectId: session.projectId,
      action: "maintenance_order.noted",
      entityType: "maintenance_order",
      entityId: order.id,
      after: { status: order.status, noteId },
    });
  });
}

// ——— Consultas de órdenes ———

export type MaintenanceOrderItem = {
  id: string;
  number: number;
  origin: MaintenanceOrigin;
  title: string;
  location: string;
  priority: MaintenancePriority;
  assignee: string | null;
  status: MaintenanceStatus;
  dueOn: string | null;
  overdue: boolean;
};

const isOpenSql = inArray(maintenanceOrders.status, [...MAINTENANCE_OPEN_STATUSES]);

/** `%` y `_` del texto buscado se toman literales. */
const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

function searchCondition(q: string | undefined): SQL | undefined {
  if (!q) return undefined;
  const { number, title } = parseMaintenanceSearch(q);
  const byNumber = number === null ? undefined : eq(maintenanceOrders.number, number);
  const byTitle = title === null ? undefined : like(maintenanceOrders.title, `%${escapeLike(title)}%`);
  return byNumber && byTitle ? or(byNumber, byTitle) : (byNumber ?? byTitle);
}

/**
 * Órdenes del proyecto, paginadas. Primero las atrasadas, luego las demás
 * abiertas por fecha prevista (sin fecha al final) y prioridad (alta primero),
 * y al final las cerradas, de la más reciente a la más antigua. Todos los roles.
 */
export async function listMaintenanceOrders(
  db: Db,
  session: ProjectSession,
  filters: MaintenanceFilters,
  today: string,
): Promise<{ rows: MaintenanceOrderItem[]; total: number; page: number; pages: number }> {
  assertRole(session, STAFF_ROLES);
  const where = and(
    eq(maintenanceOrders.projectId, session.projectId),
    filters.status ? eq(maintenanceOrders.status, filters.status) : undefined,
    filters.priority ? eq(maintenanceOrders.priority, filters.priority) : undefined,
    filters.origin ? eq(maintenanceOrders.origin, filters.origin) : undefined,
    filters.overdue ? and(isOpenSql, isNotNull(maintenanceOrders.dueOn), lt(maintenanceOrders.dueOn, today)) : undefined,
    searchCondition(filters.q),
  );
  const [totals] = await db.select({ total: count() }).from(maintenanceOrders).where(where);
  const total = totals?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(filters.page, pages);
  const open = sql`${maintenanceOrders.status} in ('pending', 'in_progress')`;
  const rows = await db
    .select({
      id: maintenanceOrders.id,
      number: maintenanceOrders.number,
      origin: maintenanceOrders.origin,
      title: maintenanceOrders.title,
      location: maintenanceOrders.location,
      priority: maintenanceOrders.priority,
      assignee: maintenanceOrders.assignee,
      status: maintenanceOrders.status,
      dueOn: maintenanceOrders.dueOn,
    })
    .from(maintenanceOrders)
    .where(where)
    .orderBy(
      sql`case when ${open} and ${maintenanceOrders.dueOn} < ${today} then 0 when ${open} then 1 else 2 end`,
      sql`case when ${open} then ${maintenanceOrders.dueOn} is null end`,
      sql`case when ${open} then ${maintenanceOrders.dueOn} end`,
      sql`case when ${open} then (case ${maintenanceOrders.priority} when 'high' then 0 when 'medium' then 1 else 2 end) end`,
      desc(maintenanceOrders.closedAt),
      desc(maintenanceOrders.number),
    )
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);
  return { rows: rows.map((r) => ({ ...r, overdue: isMaintenanceOverdue(r, today) })), total, page, pages };
}

export type MaintenancePhotoItem = { id: string; stage: MaintenancePhotoStage; position: number; width: number; height: number };

export type MaintenanceOrderDetail = MaintenanceOrderItem & {
  description: string;
  planId: string | null;
  planTitle: string | null;
  originOn: string | null;
  /** Solo si las secciones PQR y Mantenimiento están abiertas (lo decide quien llama). */
  pqr: { id: string; number: number } | null;
  createdByName: string | null;
  createdAt: Date;
  startedAt: Date | null;
  closedAt: Date | null;
  closedByName: string | null;
  workDone: string | null;
  doneOn: string | null;
  cancelReason: string | null;
  notes: { id: string; body: string; authorName: string; createdAt: Date }[];
  photos: MaintenancePhotoItem[];
};

/** Una orden del proyecto con sus notas y fotos, o null. `withPqr`: incluir el vínculo con la PQR. */
export async function getMaintenanceOrder(
  db: Db,
  session: ProjectSession,
  orderId: string,
  today: string,
  { withPqr }: { withPqr: boolean },
): Promise<MaintenanceOrderDetail | null> {
  assertRole(session, STAFF_ROLES);
  if (!isUuid(orderId)) return null;
  const [order] = await db
    .select({
      id: maintenanceOrders.id,
      number: maintenanceOrders.number,
      origin: maintenanceOrders.origin,
      title: maintenanceOrders.title,
      description: maintenanceOrders.description,
      location: maintenanceOrders.location,
      priority: maintenanceOrders.priority,
      assignee: maintenanceOrders.assignee,
      status: maintenanceOrders.status,
      dueOn: maintenanceOrders.dueOn,
      planId: maintenanceOrders.planId,
      originOn: maintenanceOrders.originOn,
      pqrId: maintenanceOrders.pqrId,
      createdBy: maintenanceOrders.createdBy,
      createdAt: maintenanceOrders.createdAt,
      startedAt: maintenanceOrders.startedAt,
      closedAt: maintenanceOrders.closedAt,
      closedBy: maintenanceOrders.closedBy,
      workDone: maintenanceOrders.workDone,
      doneOn: maintenanceOrders.doneOn,
      cancelReason: maintenanceOrders.cancelReason,
    })
    .from(maintenanceOrders)
    .where(orderWhere(session.projectId, orderId));
  if (!order) return null;

  const people = [order.createdBy, order.closedBy].filter((v): v is string => v !== null);
  const [notes, photos, names, plan, pqr] = await Promise.all([
    db
      .select({ id: maintenanceNotes.id, body: maintenanceNotes.body, createdAt: maintenanceNotes.createdAt, authorName: users.name })
      .from(maintenanceNotes)
      .innerJoin(users, eq(users.id, maintenanceNotes.createdBy))
      .where(and(eq(maintenanceNotes.projectId, session.projectId), eq(maintenanceNotes.orderId, order.id)))
      .orderBy(asc(maintenanceNotes.createdAt), asc(maintenanceNotes.id)),
    db
      .select({
        id: maintenancePhotos.id,
        stage: maintenancePhotos.stage,
        position: maintenancePhotos.position,
        width: maintenancePhotos.width,
        height: maintenancePhotos.height,
      })
      .from(maintenancePhotos)
      .where(and(eq(maintenancePhotos.projectId, session.projectId), eq(maintenancePhotos.orderId, order.id)))
      .orderBy(asc(maintenancePhotos.stage), asc(maintenancePhotos.position)),
    people.length > 0 ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, people)) : [],
    order.planId
      ? db
          .select({ title: maintenancePlans.title })
          .from(maintenancePlans)
          .where(and(eq(maintenancePlans.projectId, session.projectId), eq(maintenancePlans.id, order.planId)))
      : [],
    withPqr && order.pqrId
      ? db
          .select({ id: pqrRequests.id, number: pqrRequests.number })
          .from(pqrRequests)
          .where(and(eq(pqrRequests.projectId, session.projectId), eq(pqrRequests.id, order.pqrId)))
      : [],
  ]);
  const nameOf = (id: string | null) => (id === null ? null : (names.find((n) => n.id === id)?.name ?? null));
  // El id de la PQR solo sale dentro de `pqr`, y solo si se pidió el vínculo.
  const { createdBy, closedBy, pqrId, ...rest } = order;
  return {
    ...rest,
    overdue: isMaintenanceOverdue(order, today),
    planTitle: plan[0]?.title ?? null,
    pqr: withPqr && pqrId ? (pqr[0] ?? null) : null,
    createdByName: nameOf(createdBy),
    closedByName: nameOf(closedBy),
    notes,
    photos,
  };
}

/** Una foto de una orden del proyecto, o null (lo ajeno es igual que lo inexistente). Todos los roles. */
export async function maintenancePhoto(db: Db, session: ProjectSession, orderId: string, photoId: string): Promise<Buffer | null> {
  assertRole(session, STAFF_ROLES);
  if (!isUuid(orderId) || !isUuid(photoId)) return null;
  const [row] = await db
    .select({ jpeg: maintenancePhotos.jpeg })
    .from(maintenancePhotos)
    .where(
      and(
        eq(maintenancePhotos.projectId, session.projectId),
        eq(maintenancePhotos.orderId, orderId),
        eq(maintenancePhotos.id, photoId),
      ),
    );
  return row ? Buffer.from(row.jpeg) : null;
}

/** Inicio del panel: órdenes abiertas y atrasadas. */
export async function getMaintenanceSummary(db: Db, session: ProjectSession, today: string): Promise<{ open: number; overdue: number }> {
  assertRole(session, STAFF_ROLES);
  const [row] = await db
    .select({
      open: count(),
      overdue: sql<number>`coalesce(sum(${maintenanceOrders.dueOn} is not null and ${maintenanceOrders.dueOn} < ${today}), 0)`,
    })
    .from(maintenanceOrders)
    .where(and(eq(maintenanceOrders.projectId, session.projectId), isOpenSql));
  return { open: Number(row?.open ?? 0), overdue: Number(row?.overdue ?? 0) };
}

/** Detalle de una PQR en el panel: las órdenes que nacieron de ella. Nunca sale hacia el portal. */
export async function listPqrOrders(
  db: Db,
  session: ProjectSession,
  pqrId: string,
): Promise<{ id: string; number: number; title: string; status: MaintenanceStatus }[]> {
  assertRole(session, STAFF_ROLES);
  if (!isUuid(pqrId)) return [];
  return db
    .select({ id: maintenanceOrders.id, number: maintenanceOrders.number, title: maintenanceOrders.title, status: maintenanceOrders.status })
    .from(maintenanceOrders)
    .where(and(eq(maintenanceOrders.projectId, session.projectId), eq(maintenanceOrders.pqrId, pqrId)))
    .orderBy(asc(maintenanceOrders.number));
}

// ——— Planes ———

const planWhere = (projectId: string, planId: string) => and(eq(maintenancePlans.projectId, projectId), eq(maintenancePlans.id, planId));

const planAudit = (p: {
  status: MaintenancePlanStatus;
  priority: MaintenancePriority;
  startOn: string;
  frequencyEvery: number;
  frequencyUnit: FrequencyUnit;
  leadDays: number;
  nextOn: string;
}) => ({
  status: p.status,
  priority: p.priority,
  startOn: p.startOn,
  frequencyEvery: p.frequencyEvery,
  frequencyUnit: p.frequencyUnit,
  leadDays: p.leadDays,
  nextOn: p.nextOn,
});

/**
 * Crea un plan activo. Su primera fecha pendiente es la primera del calendario
 * desde hoy (incluido): una primera fecha pasada solo fija el calendario, no
 * crea órdenes atrasadas.
 */
export async function createMaintenancePlan(
  db: Db,
  session: ProjectSession,
  input: MaintenancePlanInput,
  now: Date = new Date(),
): Promise<{ id: string; nextOn: string }> {
  assertRole(session, WRITE_ROLES);
  const today = toBogotaDay(now);
  const plan = {
    id: crypto.randomUUID(),
    projectId: session.projectId,
    title: input.title,
    description: input.description,
    location: input.location,
    priority: input.priority,
    assignee: input.assignee,
    startOn: input.startOn,
    frequencyEvery: input.every,
    frequencyUnit: input.unit,
    leadDays: input.leadDays,
    status: "active" as const,
    nextOn: firstOnOrAfter({ startOn: input.startOn, every: input.every, unit: input.unit }, today),
    createdBy: session.authUserId,
    createdAt: now,
    updatedAt: now,
  };
  await inTransaction(db, async (tx) => {
    await tx.insert(maintenancePlans).values(plan);
    await recordAudit(tx, actor(session), {
      projectId: session.projectId,
      action: "maintenance_plan.created",
      entityType: "maintenance_plan",
      entityId: plan.id,
      after: planAudit(plan),
    });
  });
  return { id: plan.id, nextOn: plan.nextOn };
}

type LockedPlan = {
  id: string;
  status: MaintenancePlanStatus;
  title: string;
  description: string;
  location: string;
  priority: MaintenancePriority;
  assignee: string | null;
  startOn: string;
  frequencyEvery: number;
  frequencyUnit: FrequencyUnit;
  leadDays: number;
  nextOn: string;
};

async function lockPlan(tx: Db, projectId: string, planId: string): Promise<LockedPlan | undefined> {
  const [plan] = await tx
    .select({
      id: maintenancePlans.id,
      status: maintenancePlans.status,
      title: maintenancePlans.title,
      description: maintenancePlans.description,
      location: maintenancePlans.location,
      priority: maintenancePlans.priority,
      assignee: maintenancePlans.assignee,
      startOn: maintenancePlans.startOn,
      frequencyEvery: maintenancePlans.frequencyEvery,
      frequencyUnit: maintenancePlans.frequencyUnit,
      leadDays: maintenancePlans.leadDays,
      nextOn: maintenancePlans.nextOn,
    })
    .from(maintenancePlans)
    .where(planWhere(projectId, planId))
    .for("update");
  return plan;
}

/** Última fecha de origen ya creada del plan (null si aún no creó ninguna). */
async function lastOriginOn(tx: Db, projectId: string, planId: string): Promise<string | null> {
  const [row] = await tx
    .select({ last: max(maintenanceOrders.originOn) })
    .from(maintenanceOrders)
    .where(and(eq(maintenanceOrders.projectId, projectId), eq(maintenanceOrders.planId, planId)));
  return row?.last ?? null;
}

/**
 * Edita un plan no archivado. No afecta a las órdenes ya creadas. Si cambia el
 * calendario (primera fecha o frecuencia), la próxima fecha pendiente es la
 * primera del calendario nuevo desde hoy (incluido) y posterior a la última ya
 * creada, para no repetir una fecha.
 */
export async function updateMaintenancePlan(
  db: Db,
  session: ProjectSession,
  planId: string,
  input: MaintenancePlanInput,
  now: Date = new Date(),
): Promise<{ nextOn: string }> {
  assertRole(session, WRITE_ROLES);
  if (!isUuid(planId)) throw new UserError(PLAN_NOT_FOUND);
  return inTransaction(db, async (tx) => {
    const plan = await lockPlan(tx, session.projectId, planId);
    if (!plan) throw new UserError(PLAN_NOT_FOUND);
    if (plan.status === "archived") throw new UserError("El plan está archivado: ya no cambia.");
    const schedule: Schedule = { startOn: input.startOn, every: input.every, unit: input.unit };
    const calendarChanged = input.startOn !== plan.startOn || input.every !== plan.frequencyEvery || input.unit !== plan.frequencyUnit;
    let nextOn = plan.nextOn;
    if (calendarChanged) {
      const last = await lastOriginOn(tx, session.projectId, plan.id);
      const today = toBogotaDay(now);
      const floor = last !== null && addDays(last, 1) > today ? addDays(last, 1) : today;
      nextOn = firstOnOrAfter(schedule, floor);
    }
    const after = {
      title: input.title,
      description: input.description,
      location: input.location,
      priority: input.priority,
      assignee: input.assignee,
      startOn: input.startOn,
      frequencyEvery: input.every,
      frequencyUnit: input.unit,
      leadDays: input.leadDays,
      nextOn,
    };
    const fields = (["title", "description", "location", "assignee"] as const).filter((f) => plan[f] !== after[f]);
    await tx
      .update(maintenancePlans)
      .set({ ...after, updatedAt: now })
      .where(planWhere(session.projectId, plan.id));
    await recordAudit(tx, actor(session), {
      projectId: session.projectId,
      action: "maintenance_plan.updated",
      entityType: "maintenance_plan",
      entityId: plan.id,
      before: planAudit(plan),
      after: { ...planAudit({ ...after, status: plan.status }), fields },
    });
    return { nextOn };
  });
}

type PlanEvent = "pause" | "resume" | "archive";

/** Pausa (activo → pausado), reanuda (pausado → activo) o archiva (activo o pausado → archivado). */
async function changePlanStatus(db: Db, session: ProjectSession, planId: string, event: PlanEvent, now: Date): Promise<void> {
  assertRole(session, WRITE_ROLES);
  if (!isUuid(planId)) throw new UserError(PLAN_NOT_FOUND);
  await inTransaction(db, async (tx) => {
    const plan = await lockPlan(tx, session.projectId, planId);
    if (!plan) throw new UserError(PLAN_NOT_FOUND);
    if (plan.status === "archived") throw new UserError("El plan está archivado: ya no cambia.");
    let status: MaintenancePlanStatus;
    let nextOn = plan.nextOn;
    if (event === "pause") {
      if (plan.status !== "active") throw new UserError("Solo se pausa un plan activo.");
      status = "paused";
    } else if (event === "resume") {
      if (plan.status !== "paused") throw new UserError("Solo se reanuda un plan pausado.");
      status = "active";
      // Sigue con la próxima fecha futura: las que pasaron en pausa no se recuperan.
      nextOn = resumeOn(scheduleOf(plan), toBogotaDay(now), plan.nextOn);
    } else {
      status = "archived";
    }
    await tx.update(maintenancePlans).set({ status, nextOn, updatedAt: now }).where(planWhere(session.projectId, plan.id));
    await recordAudit(tx, actor(session), {
      projectId: session.projectId,
      action: `maintenance_plan.${event === "pause" ? "paused" : event === "resume" ? "resumed" : "archived"}`,
      entityType: "maintenance_plan",
      entityId: plan.id,
      before: { status: plan.status, nextOn: plan.nextOn },
      after: { status, nextOn },
    });
  });
}

export function pauseMaintenancePlan(db: Db, session: ProjectSession, planId: string, now: Date = new Date()) {
  return changePlanStatus(db, session, planId, "pause", now);
}

export function resumeMaintenancePlan(db: Db, session: ProjectSession, planId: string, now: Date = new Date()) {
  return changePlanStatus(db, session, planId, "resume", now);
}

/** Un plan no se borra: se archiva y ya no crea órdenes. */
export function archiveMaintenancePlan(db: Db, session: ProjectSession, planId: string, now: Date = new Date()) {
  return changePlanStatus(db, session, planId, "archive", now);
}

export type MaintenancePlanItem = Omit<LockedPlan, never> & {
  /** Última fecha de origen ya creada (para no repetirla al cambiar el calendario). */
  lastOriginOn: string | null;
  /** Tiene una orden abierta: no se crea otra hasta que se cierre. */
  hasOpenOrder: boolean;
};

/** Planes del proyecto: activos, pausados y al final los archivados. Todos los roles. */
export async function listMaintenancePlans(db: Db, session: ProjectSession): Promise<MaintenancePlanItem[]> {
  assertRole(session, STAFF_ROLES);
  // Sin subconsultas correlacionadas: un recuento agrupado por plan aparte.
  const [plans, orders] = await Promise.all([
    db
      .select({
        id: maintenancePlans.id,
        status: maintenancePlans.status,
        title: maintenancePlans.title,
        description: maintenancePlans.description,
        location: maintenancePlans.location,
        priority: maintenancePlans.priority,
        assignee: maintenancePlans.assignee,
        startOn: maintenancePlans.startOn,
        frequencyEvery: maintenancePlans.frequencyEvery,
        frequencyUnit: maintenancePlans.frequencyUnit,
        leadDays: maintenancePlans.leadDays,
        nextOn: maintenancePlans.nextOn,
      })
      .from(maintenancePlans)
      .where(eq(maintenancePlans.projectId, session.projectId))
      .orderBy(sql`case ${maintenancePlans.status} when 'active' then 0 when 'paused' then 1 else 2 end`, asc(maintenancePlans.nextOn)),
    db
      .select({
        planId: maintenanceOrders.planId,
        last: max(maintenanceOrders.originOn),
        open: sql<number>`coalesce(sum(${maintenanceOrders.status} in ('pending', 'in_progress')), 0)`,
      })
      .from(maintenanceOrders)
      .where(and(eq(maintenanceOrders.projectId, session.projectId), isNotNull(maintenanceOrders.planId)))
      .groupBy(maintenanceOrders.planId),
  ]);
  return plans.map((p) => {
    const o = orders.find((r) => r.planId === p.id);
    return { ...p, lastOriginOn: o?.last ?? null, hasOpenOrder: Number(o?.open ?? 0) > 0 };
  });
}

/** La PQR del proyecto de la que nacerá una orden (número para la pantalla), o null. */
export async function findPqrForOrder(db: Db, session: ProjectSession, pqrId: string): Promise<{ id: string; number: number } | null> {
  assertRole(session, WRITE_ROLES);
  if (!isUuid(pqrId)) return null;
  const [row] = await db
    .select({ id: pqrRequests.id, number: pqrRequests.number })
    .from(pqrRequests)
    .where(and(eq(pqrRequests.projectId, session.projectId), eq(pqrRequests.id, pqrId)));
  return row ?? null;
}
