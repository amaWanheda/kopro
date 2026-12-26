import "server-only";

import { and, asc, count, desc, eq, getTableName, inArray, isNull, max, sql } from "drizzle-orm";
import type { AnyMySqlColumn } from "drizzle-orm/mysql-core";

import { type CircularAudience, type CircularStatus } from "@/config/circulars";
import { PAGE_SIZE } from "@/config/lots";
import { STAFF_ROLES, WRITE_ROLES } from "@/config/roles";
import { circularAttachments, circularBlocks, circularReads, circulars, lotResidents, lots, projects, residents } from "@/db/schema";
import type { CircularDraftInput, CircularFilters } from "@/lib/validation/circulars";

import { recordAudit } from "./audit";
import type { ResidentSession } from "./auth/resident-session";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { isPdf } from "./circular-pdf";
import { insertUnlessDuplicate, UserError } from "./errors";
import { assertRole } from "./session";
import { inTransaction } from "./transaction";

/**
 * Circulares: comunicados de la administración que los residentes leen en el
 * portal. Por ahora no se envían por WhatsApp ni por correo.
 *
 * - Borrador → publicada → retirada. El borrador solo lo ve el panel y se edita
 *   y se borra. Al publicar recibe el número del proyecto (con el proyecto
 *   bloqueado: sin huecos ni repetidos; publicar dos veces la misma no gasta otro
 *   número) y la fecha. Publicada, solo se retira, con un motivo, y no vuelve a
 *   publicarse. Los triggers de la base repiten estas reglas.
 * - Destinatarios: todo el proyecto o las manzanas elegidas, que deben existir
 *   en el proyecto (se comprueba al guardar y al publicar).
 * - El residente ve las publicadas para todo el proyecto y las de la manzana del
 *   lote de su sesión, también las anteriores a su llegada, mientras siga siendo
 *   el residente de ese lote. Lo ajeno, lo retirado y los borradores no existen
 *   para él.
 * - Lectura: la primera vez que el residente abre el detalle (una fila por
 *   residente y circular). Un lote cuenta como leído si la abrió alguno de sus
 *   residentes actuales: quien dejó el lote ya no cuenta.
 * - `audit_log`: solo identificadores, destinatarios y estados; nunca el título,
 *   el texto, el motivo del retiro ni el nombre del PDF. La lectura no va al
 *   `audit_log`: queda en `circular_reads`.
 */

/** Lo que ve quien no tiene la circular a su alcance: igual que si no existiera. */
export const CIRCULAR_NOT_FOUND = "La circular no existe.";
const NOT_DRAFT = "La circular ya se publicó: no se edita ni se borra. Si tiene un error, retírala y publica otra.";

const isUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

// ——— Destinatarios ———

/**
 * Columna calificada con su tabla (`\`lots\`.\`id\``) para las subconsultas
 * correlacionadas: en un `select` sin joins, Drizzle escribe las columnas sin la
 * tabla y `project_id` se resolvería contra la tabla de la subconsulta.
 */
const col = (column: AnyMySqlColumn) => sql.raw(`\`${getTableName(column.table)}\`.\`${column.name}\``);

/** La circular `circulars` llega al lote `lots` (subconsulta correlacionada). */
const reachesLot = sql`(${col(circulars.audience)} = 'project' or exists (
  select 1 from ${circularBlocks}
  where ${col(circularBlocks.projectId)} = ${col(circulars.projectId)} and ${col(circularBlocks.circularId)} = ${col(circulars.id)}
    and ${col(circularBlocks.blockNumber)} = ${col(lots.blockNumber)}))`;

/** El lote `lots` tiene un residente activo. */
const lotHasResident = sql`exists (
  select 1 from ${lotResidents}
  inner join ${residents} on ${col(residents.projectId)} = ${col(lotResidents.projectId)} and ${col(residents.id)} = ${col(lotResidents.residentId)}
  where ${col(lotResidents.projectId)} = ${col(lots.projectId)} and ${col(lotResidents.lotId)} = ${col(lots.id)} and ${col(residents.deletedAt)} is null)`;

/** Algún residente actual (activo) del lote `lots` abrió la circular `circulars`. */
const lotHasRead = sql`exists (
  select 1 from ${lotResidents}
  inner join ${residents} on ${col(residents.projectId)} = ${col(lotResidents.projectId)} and ${col(residents.id)} = ${col(lotResidents.residentId)}
  inner join ${circularReads} on ${col(circularReads.projectId)} = ${col(lotResidents.projectId)}
    and ${col(circularReads.residentId)} = ${col(lotResidents.residentId)} and ${col(circularReads.circularId)} = ${col(circulars.id)}
  where ${col(lotResidents.projectId)} = ${col(lots.projectId)} and ${col(lotResidents.lotId)} = ${col(lots.id)} and ${col(residents.deletedAt)} is null)`;

/** Primera lectura del lote `lots` entre sus residentes actuales. */
const lotFirstRead = sql<Date | string | null>`(
  select min(${col(circularReads.readAt)}) from ${lotResidents}
  inner join ${residents} on ${col(residents.projectId)} = ${col(lotResidents.projectId)} and ${col(residents.id)} = ${col(lotResidents.residentId)}
  inner join ${circularReads} on ${col(circularReads.projectId)} = ${col(lotResidents.projectId)}
    and ${col(circularReads.residentId)} = ${col(lotResidents.residentId)} and ${col(circularReads.circularId)} = ${col(circulars.id)}
  where ${col(lotResidents.projectId)} = ${col(lots.projectId)} and ${col(lotResidents.lotId)} = ${col(lots.id)} and ${col(residents.deletedAt)} is null)`;

/** Lotes con residente a los que llega la circular, y cuántos de ellos la leyeron (subconsultas para la lista). */
const recipientLots = sql<number>`(select count(*) from ${lots} where ${col(lots.projectId)} = ${col(circulars.projectId)} and ${reachesLot} and ${lotHasResident})`;
const readLots = sql<number>`(select count(*) from ${lots} where ${col(lots.projectId)} = ${col(circulars.projectId)} and ${reachesLot} and ${lotHasRead})`;

/** Orden natural de manzanas y lotes («2» antes que «10»; los de letras al final). */
const naturalOrder = (column: AnyMySqlColumn) => [sql`length(${column})`, asc(column)];

// ——— Comunes ———

async function blocksOf(db: Db, projectId: string, circularId: string): Promise<string[]> {
  const rows = await db
    .select({ block: circularBlocks.blockNumber })
    .from(circularBlocks)
    .where(and(eq(circularBlocks.projectId, projectId), eq(circularBlocks.circularId, circularId)))
    .orderBy(sql`length(${circularBlocks.blockNumber})`, asc(circularBlocks.blockNumber));
  return rows.map((r) => r.block);
}

/** Las manzanas existen en el proyecto (tienen al menos un lote). Si no, `UserError` con las que faltan. */
async function assertBlocksExist(db: Db, projectId: string, blocks: readonly string[]): Promise<void> {
  if (blocks.length === 0) return;
  const found = await db
    .selectDistinct({ block: lots.blockNumber })
    .from(lots)
    .where(and(eq(lots.projectId, projectId), inArray(lots.blockNumber, [...blocks])));
  const known = new Set(found.map((r) => r.block));
  const missing = blocks.filter((b) => !known.has(b));
  if (missing.length > 0) {
    throw new UserError(
      missing.length === 1 ? `La manzana ${missing[0]} no existe en el proyecto.` : `Las manzanas ${missing.join(", ")} no existen en el proyecto.`,
      "blocks",
    );
  }
}

/** Bloquea la circular del proyecto. `UserError` si no es del proyecto o no existe. */
async function lockCircular(tx: Db, projectId: string, circularId: string) {
  if (!isUuid(circularId)) throw new UserError(CIRCULAR_NOT_FOUND);
  const [row] = await tx
    .select({ id: circulars.id, status: circulars.status, audience: circulars.audience, important: circulars.important })
    .from(circulars)
    .where(and(eq(circulars.projectId, projectId), eq(circulars.id, circularId)))
    .for("update");
  if (!row) throw new UserError(CIRCULAR_NOT_FOUND);
  return row;
}

async function lockDraft(tx: Db, projectId: string, circularId: string) {
  const row = await lockCircular(tx, projectId, circularId);
  if (row.status !== "draft") throw new UserError(NOT_DRAFT);
  return row;
}

async function replaceBlocks(tx: Db, projectId: string, circularId: string, blocks: readonly string[]): Promise<void> {
  await tx.delete(circularBlocks).where(and(eq(circularBlocks.projectId, projectId), eq(circularBlocks.circularId, circularId)));
  if (blocks.length > 0) {
    await tx.insert(circularBlocks).values(blocks.map((blockNumber) => ({ projectId, circularId, blockNumber })));
  }
}

const actor = (session: ProjectSession) => ({ authUserId: session.authUserId });

// ——— Panel: borradores ———

/** Panel: manzanas del proyecto (las que tienen lotes), para elegir destinatarios. Todos los roles del panel. */
export async function listProjectBlocks(db: Db, session: ProjectSession): Promise<string[]> {
  assertRole(session, STAFF_ROLES);
  const rows = await db
    .selectDistinct({ block: lots.blockNumber })
    .from(lots)
    .where(eq(lots.projectId, session.projectId))
    .orderBy(...naturalOrder(lots.blockNumber));
  return rows.map((r) => r.block);
}

/** Panel: crea un borrador. Solo superadmin y admin. */
export async function createCircularDraft(db: Db, session: ProjectSession, input: CircularDraftInput, now: Date = new Date()): Promise<{ id: string }> {
  assertRole(session, WRITE_ROLES);
  return inTransaction(db, async (tx) => {
    await assertBlocksExist(tx, session.projectId, input.blocks);
    const id = crypto.randomUUID();
    await tx.insert(circulars).values({
      id,
      projectId: session.projectId,
      audience: input.audience,
      important: input.important,
      title: input.title,
      body: input.body,
      createdBy: session.authUserId,
      createdAt: now,
      updatedAt: now,
    });
    await replaceBlocks(tx, session.projectId, id, input.blocks);
    await recordAudit(tx, actor(session), {
      projectId: session.projectId,
      action: "circular.created",
      entityType: "circular",
      entityId: id,
      after: { status: "draft", audience: input.audience, blocks: input.blocks, important: input.important },
    });
    return { id };
  });
}

/** Panel: edita un borrador (título, texto, destinatarios e «Importante»). */
export async function updateCircularDraft(db: Db, session: ProjectSession, circularId: string, input: CircularDraftInput, now: Date = new Date()): Promise<void> {
  assertRole(session, WRITE_ROLES);
  await inTransaction(db, async (tx) => {
    const before = await lockDraft(tx, session.projectId, circularId);
    await assertBlocksExist(tx, session.projectId, input.blocks);
    const beforeBlocks = await blocksOf(tx, session.projectId, circularId);
    await tx
      .update(circulars)
      .set({ audience: input.audience, important: input.important, title: input.title, body: input.body, updatedAt: now })
      .where(and(eq(circulars.projectId, session.projectId), eq(circulars.id, circularId)));
    await replaceBlocks(tx, session.projectId, circularId, input.blocks);
    await recordAudit(tx, actor(session), {
      projectId: session.projectId,
      action: "circular.updated",
      entityType: "circular",
      entityId: circularId,
      before: { status: "draft", audience: before.audience, blocks: beforeBlocks, important: before.important },
      after: { status: "draft", audience: input.audience, blocks: input.blocks, important: input.important },
    });
  });
}

/** Panel: borra un borrador, con sus manzanas y su PDF. Una publicada nunca se borra. */
export async function deleteCircularDraft(db: Db, session: ProjectSession, circularId: string): Promise<void> {
  assertRole(session, WRITE_ROLES);
  await inTransaction(db, async (tx) => {
    const before = await lockDraft(tx, session.projectId, circularId);
    const beforeBlocks = await blocksOf(tx, session.projectId, circularId);
    const [attachment] = await tx
      .select({ id: circularAttachments.id })
      .from(circularAttachments)
      .where(and(eq(circularAttachments.projectId, session.projectId), eq(circularAttachments.circularId, circularId)));
    await tx.delete(circularAttachments).where(and(eq(circularAttachments.projectId, session.projectId), eq(circularAttachments.circularId, circularId)));
    await replaceBlocks(tx, session.projectId, circularId, []);
    await tx.delete(circulars).where(and(eq(circulars.projectId, session.projectId), eq(circulars.id, circularId)));
    await recordAudit(tx, actor(session), {
      projectId: session.projectId,
      action: "circular.deleted",
      entityType: "circular",
      entityId: circularId,
      before: { status: "draft", audience: before.audience, blocks: beforeBlocks, important: before.important, attachmentId: attachment?.id ?? null },
    });
  });
}

/**
 * Panel, antes de leer el cuerpo de una subida: la circular es un borrador del
 * proyecto. La transacción que guarda el PDF lo vuelve a comprobar con bloqueo.
 */
export async function isProjectDraft(db: Db, session: ProjectSession, circularId: string): Promise<boolean> {
  assertRole(session, WRITE_ROLES);
  if (!isUuid(circularId)) return false;
  const [row] = await db
    .select({ id: circulars.id })
    .from(circulars)
    .where(and(eq(circulars.projectId, session.projectId), eq(circulars.id, circularId), eq(circulars.status, "draft")));
  return row !== undefined;
}

/** Panel: pone o cambia el PDF de un borrador. `fileName` ya viene limpio; el contenido se vuelve a comprobar. */
export async function setCircularPdf(
  db: Db,
  session: ProjectSession,
  circularId: string,
  file: { fileName: string; pdf: Buffer },
  now: Date = new Date(),
): Promise<{ attachmentId: string }> {
  assertRole(session, WRITE_ROLES);
  if (!isPdf(file.pdf)) throw new UserError("El archivo no es un PDF válido.");
  return inTransaction(db, async (tx) => {
    await lockDraft(tx, session.projectId, circularId);
    const where = and(eq(circularAttachments.projectId, session.projectId), eq(circularAttachments.circularId, circularId));
    const [previous] = await tx.select({ id: circularAttachments.id }).from(circularAttachments).where(where);
    await tx.delete(circularAttachments).where(where);
    const attachmentId = crypto.randomUUID();
    await tx.insert(circularAttachments).values({
      id: attachmentId,
      projectId: session.projectId,
      circularId,
      fileName: file.fileName,
      pdf: file.pdf,
      createdAt: now,
    });
    await recordAudit(tx, actor(session), {
      projectId: session.projectId,
      action: "circular.attachment_set",
      entityType: "circular",
      entityId: circularId,
      before: { status: "draft", attachmentId: previous?.id ?? null },
      after: { status: "draft", attachmentId, bytes: file.pdf.length },
    });
    return { attachmentId };
  });
}

/** Panel: quita el PDF de un borrador. */
export async function removeCircularPdf(db: Db, session: ProjectSession, circularId: string): Promise<void> {
  assertRole(session, WRITE_ROLES);
  await inTransaction(db, async (tx) => {
    await lockDraft(tx, session.projectId, circularId);
    const where = and(eq(circularAttachments.projectId, session.projectId), eq(circularAttachments.circularId, circularId));
    const [previous] = await tx.select({ id: circularAttachments.id }).from(circularAttachments).where(where);
    if (!previous) return;
    await tx.delete(circularAttachments).where(where);
    await recordAudit(tx, actor(session), {
      projectId: session.projectId,
      action: "circular.attachment_removed",
      entityType: "circular",
      entityId: circularId,
      before: { status: "draft", attachmentId: previous.id },
      after: { status: "draft", attachmentId: null },
    });
  });
}

// ——— Panel: publicar y retirar ———

/** Panel: a cuántos lotes con residente llega hoy la circular (para confirmar la publicación). */
export async function countCircularRecipients(db: Db, session: ProjectSession, circularId: string): Promise<number> {
  assertRole(session, STAFF_ROLES);
  if (!isUuid(circularId)) return 0;
  const [row] = await db
    .select({ total: recipientLots })
    .from(circulars)
    .where(and(eq(circulars.projectId, session.projectId), eq(circulars.id, circularId)));
  return Number(row?.total ?? 0);
}

/**
 * Panel: publica un borrador. Con el proyecto bloqueado (como en las PQR): el
 * número es el siguiente del proyecto, sin huecos; dos publicaciones a la vez se
 * esperan y no lo repiten. Publicar otra vez la misma falla sin gastar número.
 */
export async function publishCircular(db: Db, session: ProjectSession, circularId: string, now: Date = new Date()): Promise<{ number: number }> {
  assertRole(session, WRITE_ROLES);
  if (!isUuid(circularId)) throw new UserError(CIRCULAR_NOT_FOUND);
  return inTransaction(db, async (tx) => {
    // Siempre primero el proyecto y luego la circular: el mismo orden en toda publicación.
    await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, session.projectId)).for("update");
    const circular = await lockCircular(tx, session.projectId, circularId);
    if (circular.status === "published") throw new UserError("La circular ya está publicada.");
    if (circular.status === "withdrawn") throw new UserError("La circular fue retirada: no se vuelve a publicar. Crea otra.");
    const blocks = await blocksOf(tx, session.projectId, circularId);
    if (circular.audience === "blocks" && blocks.length === 0) throw new UserError("Elige al menos una manzana antes de publicar.", "blocks");
    await assertBlocksExist(tx, session.projectId, blocks);

    const [last] = await tx.select({ number: max(circulars.number) }).from(circulars).where(eq(circulars.projectId, session.projectId));
    const number = (last?.number ?? 0) + 1;
    await tx
      .update(circulars)
      .set({ status: "published", number, publishedAt: now, publishedBy: session.authUserId })
      .where(and(eq(circulars.projectId, session.projectId), eq(circulars.id, circularId)));
    await recordAudit(tx, actor(session), {
      projectId: session.projectId,
      action: "circular.published",
      entityType: "circular",
      entityId: circularId,
      before: { status: "draft" },
      after: { status: "published", number, audience: circular.audience, blocks, important: circular.important },
    });
    return { number };
  });
}

/** Panel: retira una publicada con un motivo (lo ve solo el panel). Deja de verse en el portal; no se vuelve a publicar. */
export async function withdrawCircular(db: Db, session: ProjectSession, circularId: string, reason: string, now: Date = new Date()): Promise<void> {
  assertRole(session, WRITE_ROLES);
  if (reason.trim() === "") throw new UserError("Escribe el motivo del retiro.", "reason");
  await inTransaction(db, async (tx) => {
    const circular = await lockCircular(tx, session.projectId, circularId);
    if (circular.status === "draft") throw new UserError("Un borrador no se retira: bórralo.");
    if (circular.status === "withdrawn") throw new UserError("La circular ya fue retirada.");
    await tx
      .update(circulars)
      .set({ status: "withdrawn", withdrawnAt: now, withdrawnBy: session.authUserId, withdrawalReason: reason })
      .where(and(eq(circulars.projectId, session.projectId), eq(circulars.id, circularId)));
    await recordAudit(tx, actor(session), {
      projectId: session.projectId,
      action: "circular.withdrawn",
      entityType: "circular",
      entityId: circularId,
      before: { status: "published" },
      after: { status: "withdrawn" },
    });
  });
}

// ——— Panel: consultas ———

export type StaffCircularItem = {
  id: string;
  number: number | null;
  title: string;
  status: CircularStatus;
  audience: CircularAudience;
  blocks: string[];
  important: boolean;
  createdAt: Date;
  publishedAt: Date | null;
  withdrawnAt: Date | null;
  /** Lotes con residente a los que llega hoy y cuántos la leyeron. Null en un borrador. */
  reads: { read: number; total: number } | null;
};

/**
 * Panel: circulares del proyecto, paginadas. Primero los borradores (del más
 * reciente al más antiguo) y después las publicadas y retiradas, de la más
 * reciente a la más antigua. Todos los roles del panel.
 */
export async function listStaffCirculars(
  db: Db,
  session: ProjectSession,
  filters: CircularFilters,
): Promise<{ rows: StaffCircularItem[]; total: number; page: number; pages: number }> {
  assertRole(session, STAFF_ROLES);
  const where = and(eq(circulars.projectId, session.projectId), filters.status ? eq(circulars.status, filters.status) : undefined);
  const [totals] = await db.select({ total: count() }).from(circulars).where(where);
  const total = totals?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(filters.page, pages);
  const rows = await db
    .select({
      id: circulars.id,
      number: circulars.number,
      title: circulars.title,
      status: circulars.status,
      audience: circulars.audience,
      important: circulars.important,
      createdAt: circulars.createdAt,
      publishedAt: circulars.publishedAt,
      withdrawnAt: circulars.withdrawnAt,
      recipients: recipientLots,
      readers: readLots,
    })
    .from(circulars)
    .where(where)
    .orderBy(sql`${circulars.status} = 'draft' desc`, desc(sql`coalesce(${circulars.publishedAt}, ${circulars.createdAt})`), desc(circulars.id))
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);
  const blocks = await blocksByCircular(db, session.projectId, rows.map((r) => r.id));
  return {
    rows: rows.map(({ recipients, readers, ...r }) => ({
      ...r,
      blocks: blocks.get(r.id) ?? [],
      reads: r.status === "draft" ? null : { read: Number(readers), total: Number(recipients) },
    })),
    total,
    page,
    pages,
  };
}

async function blocksByCircular(db: Db, projectId: string, ids: readonly string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (ids.length === 0) return map;
  const rows = await db
    .select({ circularId: circularBlocks.circularId, block: circularBlocks.blockNumber })
    .from(circularBlocks)
    .where(and(eq(circularBlocks.projectId, projectId), inArray(circularBlocks.circularId, [...ids])))
    .orderBy(sql`length(${circularBlocks.blockNumber})`, asc(circularBlocks.blockNumber));
  for (const r of rows) map.set(r.circularId, [...(map.get(r.circularId) ?? []), r.block]);
  return map;
}

export type CircularAttachmentInfo = { fileName: string; bytes: number };

export type LotReadRow = { lotId: string; blockNumber: string; lotNumber: string; readAt: Date | null };

export type StaffCircularDetail = Omit<StaffCircularItem, "reads"> & {
  body: string;
  updatedAt: Date;
  withdrawalReason: string | null;
  attachment: CircularAttachmentInfo | null;
  /** Lotes con residente a los que llega hoy. */
  recipients: number;
  /** Lectura por lote (null en un borrador). */
  lotReads: LotReadRow[] | null;
};

/** Panel: una circular del proyecto con su lectura por lote. Null si no es del proyecto. Todos los roles del panel. */
export async function getStaffCircular(db: Db, session: ProjectSession, circularId: string): Promise<StaffCircularDetail | null> {
  assertRole(session, STAFF_ROLES);
  if (!isUuid(circularId)) return null;
  const [row] = await db
    .select({
      id: circulars.id,
      number: circulars.number,
      title: circulars.title,
      body: circulars.body,
      status: circulars.status,
      audience: circulars.audience,
      important: circulars.important,
      createdAt: circulars.createdAt,
      updatedAt: circulars.updatedAt,
      publishedAt: circulars.publishedAt,
      withdrawnAt: circulars.withdrawnAt,
      withdrawalReason: circulars.withdrawalReason,
      recipients: recipientLots,
    })
    .from(circulars)
    .where(and(eq(circulars.projectId, session.projectId), eq(circulars.id, circularId)));
  if (!row) return null;
  const [blocks, attachment, lotReads] = await Promise.all([
    blocksOf(db, session.projectId, circularId),
    attachmentInfo(db, session.projectId, circularId),
    row.status === "draft" ? Promise.resolve(null) : lotReadsOf(db, session.projectId, circularId),
  ]);
  return { ...row, recipients: Number(row.recipients), blocks, attachment, lotReads };
}

async function attachmentInfo(db: Db, projectId: string, circularId: string): Promise<CircularAttachmentInfo | null> {
  const [row] = await db
    .select({ fileName: circularAttachments.fileName, bytes: sql<number>`length(${circularAttachments.pdf})` })
    .from(circularAttachments)
    .where(and(eq(circularAttachments.projectId, projectId), eq(circularAttachments.circularId, circularId)));
  return row ? { fileName: row.fileName, bytes: Number(row.bytes) } : null;
}

/** Lotes con residente a los que llega la circular, con su primera lectura (de sus residentes actuales). */
async function lotReadsOf(db: Db, projectId: string, circularId: string): Promise<LotReadRow[]> {
  const rows = await db
    .select({ lotId: lots.id, blockNumber: lots.blockNumber, lotNumber: lots.lotNumber, readAt: lotFirstRead })
    .from(lots)
    .innerJoin(circulars, and(eq(circulars.projectId, lots.projectId), eq(circulars.id, circularId)))
    .where(and(eq(lots.projectId, projectId), reachesLot, lotHasResident))
    .orderBy(...naturalOrder(lots.blockNumber), ...naturalOrder(lots.lotNumber));
  return rows.map((r) => ({ ...r, readAt: r.readAt === null ? null : new Date(r.readAt instanceof Date ? r.readAt : `${r.readAt.replace(" ", "T")}Z`) }));
}

/** Panel: el PDF de una circular del proyecto (cualquier estado), o null. Todos los roles del panel. */
export async function staffCircularPdf(db: Db, session: ProjectSession, circularId: string): Promise<{ fileName: string; pdf: Buffer } | null> {
  assertRole(session, STAFF_ROLES);
  if (!isUuid(circularId)) return null;
  const [row] = await db
    .select({ fileName: circularAttachments.fileName, pdf: circularAttachments.pdf })
    .from(circularAttachments)
    .where(and(eq(circularAttachments.projectId, session.projectId), eq(circularAttachments.circularId, circularId)));
  return row ? { fileName: row.fileName, pdf: Buffer.from(row.pdf) } : null;
}

// ——— Portal ———

/**
 * Manzana del lote de la sesión, si el residente sigue activo y sigue siendo el
 * de ese lote. Null si ya no: entonces no ve ninguna circular.
 */
async function sessionBlock(db: Db, session: ResidentSession): Promise<string | null> {
  const [row] = await db
    .select({ block: lots.blockNumber })
    .from(lotResidents)
    .innerJoin(lots, and(eq(lots.projectId, lotResidents.projectId), eq(lots.id, lotResidents.lotId)))
    .innerJoin(residents, and(eq(residents.projectId, lotResidents.projectId), eq(residents.id, lotResidents.residentId)))
    .where(
      and(
        eq(lotResidents.projectId, session.projectId),
        eq(lotResidents.lotId, session.lotId),
        eq(lotResidents.residentId, session.residentId),
        isNull(residents.deletedAt),
      ),
    );
  return row?.block ?? null;
}

/** Publicadas del proyecto de la sesión para todo el proyecto o para la manzana `block`. */
const visibleTo = (session: ResidentSession, block: string) =>
  and(
    eq(circulars.projectId, session.projectId),
    eq(circulars.status, "published"),
    sql`(${col(circulars.audience)} = 'project' or exists (
      select 1 from ${circularBlocks}
      where ${col(circularBlocks.projectId)} = ${col(circulars.projectId)} and ${col(circularBlocks.circularId)} = ${col(circulars.id)}
        and ${col(circularBlocks.blockNumber)} = ${block}))`,
  );

/** El residente de la sesión ya abrió la circular. */
const readBy = (session: ResidentSession) => sql<number>`exists (
  select 1 from ${circularReads}
  where ${col(circularReads.projectId)} = ${col(circulars.projectId)} and ${col(circularReads.circularId)} = ${col(circulars.id)}
    and ${col(circularReads.residentId)} = ${session.residentId})`;

export type ResidentCircularItem = {
  id: string;
  number: number;
  title: string;
  important: boolean;
  publishedAt: Date;
  read: boolean;
};

/** Cuántas circulares muestra el portal (las más recientes). */
export const RESIDENT_CIRCULAR_LIMIT = 100;

/** Portal: las circulares que le llegan al residente, de la más reciente a la más antigua (las importantes no saltan arriba). */
export async function listResidentCirculars(db: Db, session: ResidentSession): Promise<ResidentCircularItem[]> {
  assertRole(session, ["residente"]);
  const block = await sessionBlock(db, session);
  if (block === null) return [];
  const rows = await db
    .select({
      id: circulars.id,
      number: circulars.number,
      title: circulars.title,
      important: circulars.important,
      publishedAt: circulars.publishedAt,
      read: readBy(session),
    })
    .from(circulars)
    .where(visibleTo(session, block))
    .orderBy(desc(circulars.publishedAt), desc(circulars.number))
    .limit(RESIDENT_CIRCULAR_LIMIT);
  return rows.map((r) => ({ ...r, number: r.number ?? 0, publishedAt: r.publishedAt ?? new Date(0), read: Boolean(Number(r.read)) }));
}

/** Portal, inicio: cuántas circulares que le llegan aún no ha abierto el residente. */
export async function countUnreadCirculars(db: Db, session: ResidentSession): Promise<number> {
  assertRole(session, ["residente"]);
  const block = await sessionBlock(db, session);
  if (block === null) return 0;
  const [row] = await db
    .select({ total: count() })
    .from(circulars)
    .where(and(visibleTo(session, block), sql`not ${readBy(session)}`));
  return row?.total ?? 0;
}

export type ResidentCircularDetail = ResidentCircularItem & { body: string; attachment: CircularAttachmentInfo | null };

/** Portal: una circular que le llega al residente, o null (borrador, retirada, ajena o inexistente). No registra la lectura. */
export async function getResidentCircular(db: Db, session: ResidentSession, circularId: string): Promise<ResidentCircularDetail | null> {
  assertRole(session, ["residente"]);
  if (!isUuid(circularId)) return null;
  const block = await sessionBlock(db, session);
  if (block === null) return null;
  const [row] = await db
    .select({
      id: circulars.id,
      number: circulars.number,
      title: circulars.title,
      body: circulars.body,
      important: circulars.important,
      publishedAt: circulars.publishedAt,
      read: readBy(session),
    })
    .from(circulars)
    .where(and(visibleTo(session, block), eq(circulars.id, circularId)));
  if (!row) return null;
  return {
    ...row,
    number: row.number ?? 0,
    publishedAt: row.publishedAt ?? new Date(0),
    read: Boolean(Number(row.read)),
    attachment: await attachmentInfo(db, session.projectId, circularId),
  };
}

/**
 * Portal: registra que el residente abrió la circular (solo la primera vez).
 * Devuelve true si es la primera. Lo que no le llega responde `UserError`, igual
 * que lo inexistente.
 */
export async function markCircularRead(db: Db, session: ResidentSession, circularId: string, now: Date = new Date()): Promise<boolean> {
  assertRole(session, ["residente"]);
  if (!isUuid(circularId)) throw new UserError(CIRCULAR_NOT_FOUND);
  const block = await sessionBlock(db, session);
  if (block === null) throw new UserError(CIRCULAR_NOT_FOUND);
  const [visible] = await db.select({ id: circulars.id }).from(circulars).where(and(visibleTo(session, block), eq(circulars.id, circularId)));
  if (!visible) throw new UserError(CIRCULAR_NOT_FOUND);
  return insertUnlessDuplicate("PRIMARY", () =>
    db.insert(circularReads).values({ projectId: session.projectId, circularId, residentId: session.residentId, readAt: now }),
  );
}

/** Portal: el PDF de una circular que le llega al residente, o null (lo ajeno, lo retirado y los borradores, igual que lo inexistente). */
export async function residentCircularPdf(db: Db, session: ResidentSession, circularId: string): Promise<{ fileName: string; pdf: Buffer } | null> {
  assertRole(session, ["residente"]);
  if (!isUuid(circularId)) return null;
  const block = await sessionBlock(db, session);
  if (block === null) return null;
  const [row] = await db
    .select({ fileName: circularAttachments.fileName, pdf: circularAttachments.pdf })
    .from(circularAttachments)
    .innerJoin(circulars, and(eq(circulars.projectId, circularAttachments.projectId), eq(circulars.id, circularAttachments.circularId)))
    .where(and(visibleTo(session, block), eq(circulars.id, circularId)));
  return row ? { fileName: row.fileName, pdf: Buffer.from(row.pdf) } : null;
}
