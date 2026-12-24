import "server-only";

import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import { z } from "zod";

import { WRITE_ROLES } from "@/config/roles";
import { ibcNotices, ibcRates, type IBC_NOTICE_KINDS } from "@/db/schema";
import { todayInBogota } from "@/lib/dates";
import { lateRateFromIbc } from "@/lib/late-rate";

import { recordAudit } from "./audit";
import type { StaffSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { UserError } from "./errors";
import { assertRole } from "./session";
import { inTransaction } from "./transaction";

export type IbcNoticeRow = {
  id: string;
  kind: (typeof IBC_NOTICE_KINDS)[number];
  /** Primer día del mes. */
  month: string;
  /** IBC oficial publicado. */
  officialPct: string;
  /** Tasa de mora que resulta del oficial (1,5 × IBC). */
  officialLateRatePct: string;
  /** Solo en `mismatch`: el IBC registrado, que sigue rigiendo, y su tasa. */
  recordedPct: string | null;
  recordedLateRatePct: string | null;
  resolution: string;
  createdAt: Date;
  reviewedAt: Date | null;
};

const plain = (value: string) => new Decimal(value).toFixed();

/** Avisos del IBC (nacionales): primero los pendientes, luego los más nuevos. */
export async function listIbcNotices(db: Db, limit = 24): Promise<IbcNoticeRow[]> {
  const rows = await db
    .select({
      id: ibcNotices.id,
      kind: ibcNotices.kind,
      month: ibcNotices.month,
      officialPct: ibcNotices.officialPct,
      recordedPct: ibcNotices.recordedPct,
      resolution: ibcNotices.resolution,
      createdAt: ibcNotices.createdAt,
      reviewedAt: ibcNotices.reviewedAt,
    })
    .from(ibcNotices)
    .orderBy(sql`${ibcNotices.reviewedAt} is not null`, desc(ibcNotices.createdAt))
    .limit(limit);
  return rows.map((r) => ({
    ...r,
    officialPct: plain(r.officialPct),
    officialLateRatePct: lateRateFromIbc(r.officialPct),
    recordedPct: r.recordedPct === null ? null : plain(r.recordedPct),
    recordedLateRatePct: r.recordedPct === null ? null : lateRateFromIbc(r.recordedPct),
  }));
}

/**
 * Mes en curso (`2026-12-01`) si aún no tiene IBC registrado; null si ya lo
 * tiene. Es una alerta calculada: desaparece sola cuando el dato llega o se
 * registra a mano.
 */
export async function missingCurrentIbc(db: Db, today: string = todayInBogota()): Promise<string | null> {
  const month = `${today.slice(0, 7)}-01`;
  const [row] = await db.select({ month: ibcRates.month }).from(ibcRates).where(eq(ibcRates.month, month));
  return row ? null : month;
}

/** Avisos del IBC sin revisar, más uno si falta el IBC del mes en curso (indicador de la barra lateral). */
export async function countOpenIbcAlerts(db: Db, today: string = todayInBogota()): Promise<number> {
  const [[row], missing] = await Promise.all([
    db.select({ n: count() }).from(ibcNotices).where(isNull(ibcNotices.reviewedAt)),
    missingCurrentIbc(db, today),
  ]);
  return (row?.n ?? 0) + (missing ? 1 : 0);
}

export const reviewIbcNoticeSchema = z.object({ noticeId: z.uuid("Aviso inválido.") });

/** Marca un aviso del IBC como revisado, una sola vez, con registro en `audit_log` (sin proyecto: es nacional). */
export async function reviewIbcNotice(db: Db, session: StaffSession, input: unknown): Promise<void> {
  assertRole(session, WRITE_ROLES);
  const { noticeId } = reviewIbcNoticeSchema.parse(input);
  await inTransaction(db, async (tx) => {
    const [notice] = await tx
      .select({ id: ibcNotices.id, kind: ibcNotices.kind, month: ibcNotices.month, reviewedAt: ibcNotices.reviewedAt })
      .from(ibcNotices)
      .where(eq(ibcNotices.id, noticeId))
      .for("update");
    if (!notice) throw new UserError("El aviso no existe.");
    if (notice.reviewedAt) throw new UserError("El aviso ya estaba revisado.");
    const reviewedAt = new Date();
    await tx
      .update(ibcNotices)
      .set({ reviewedAt, reviewedBy: session.authUserId })
      .where(and(eq(ibcNotices.id, notice.id), isNull(ibcNotices.reviewedAt)));
    await recordAudit(tx, session, {
      projectId: null,
      action: "ibc_notice.reviewed",
      entityType: "ibc_rate",
      entityId: notice.month,
      before: { reviewedAt: null },
      after: { kind: notice.kind, noticeId: notice.id, reviewedAt: reviewedAt.toISOString() },
    });
  });
}
