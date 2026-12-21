import "server-only";

import { and, asc, eq, gte, inArray, sql } from "drizzle-orm";

import { feeMonths, fees, projects } from "@/db/schema";
import { currentFeeAmount, periodOf, type CurrentFeeChoice } from "@/lib/current-fee";
import { formatCOP } from "@/lib/money";

import { type AuditEntry, recordAudit } from "./audit";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { UserError } from "./errors";

/**
 * Cuotas de un lote que se asigna a un residente cuando el proyecto ya tiene
 * cuotas ordinarias generadas para el resto de lotes (alta, edición,
 * reactivación o importación), en la transacción de quien asigna:
 *
 * - Meses siguientes al mes en curso: la cuota completa de cada mes ya generado.
 * - Mes en curso, si ya está generado: según la elección de la administración
 *   (completa, proporcional, ninguna o un monto manual ≤ la completa). La cuota
 *   lleva el día de la asignación: la mora no corre antes.
 *
 * Solo la ordinaria. El monto de cada mes es el vigente en su definición
 * (`fee_months`): si se editó, el nuevo. Si el lote ya tiene la ordinaria de un
 * mes, no se toca ni se duplica.
 */

/** Cuota de referencia de un mes: la definición vigente del mes. */
export type ReferenceFee = { period: string; amount: number; assemblyReference: string };

/** Meses con cuota ordinaria desde `fromPeriod`, con su valor vigente y su acta. */
export async function referenceFees(db: Db, projectId: string, fromPeriod: string): Promise<ReferenceFee[]> {
  return db
    .select({ period: feeMonths.period, amount: feeMonths.amount, assemblyReference: feeMonths.assemblyReference })
    .from(feeMonths)
    .where(and(eq(feeMonths.projectId, projectId), gte(feeMonths.period, fromPeriod)))
    .orderBy(asc(feeMonths.period));
}

/** Cuota del mes en curso ya generada en el proyecto (para avisar en el formulario), o null. */
export async function currentMonthFee(db: Db, projectId: string, today: string): Promise<ReferenceFee | null> {
  const period = periodOf(today);
  const [current] = (await referenceFees(db, projectId, period)).filter((r) => r.period === period);
  return current ?? null;
}

export type AssignmentFeeOptions = {
  /** Día de la asignación en Colombia (`2026-12-18`). */
  today: string;
  /** Elección para la cuota del mes en curso de cada lote; `undefined` si no se eligió. */
  currentFee: (lotId: string) => CurrentFeeChoice | undefined;
};

export const CURRENT_FEE_REQUIRED = "Este mes ya tiene cuota generada para los demás lotes: elige qué hacer con la de este lote.";

/**
 * Crea las cuotas de los lotes recién asignados. Devuelve cuántas creó.
 * Lanza `UserError` si falta la elección del mes en curso o el monto manual
 * supera la cuota completa: no se guarda nada.
 */
export async function createAssignmentFees(
  tx: Db,
  session: ProjectSession,
  lotIds: readonly string[],
  { today, currentFee }: AssignmentFeeOptions,
): Promise<number> {
  if (lotIds.length === 0) return 0;
  const { projectId } = session;
  const current = periodOf(today);

  // Una a la vez con la generación de cuotas (que también bloquea el proyecto).
  await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for("update");

  const references = await referenceFees(tx, projectId, current);
  if (references.length === 0) return 0;

  const existing = await tx
    .select({ lotId: fees.lotId, period: fees.period })
    .from(fees)
    .where(
      and(
        eq(fees.projectId, projectId),
        eq(fees.kind, "ordinary"),
        inArray(fees.lotId, [...lotIds]),
        inArray(
          fees.period,
          references.map((r) => r.period),
        ),
      ),
    );
  const taken = new Set(existing.map((e) => `${e.lotId}|${e.period}`));

  type NewFee = { lotId: string; period: string; amount: number; assemblyReference: string; assignedOn: string | null };
  const toCreate: NewFee[] = [];
  const summaries: AuditEntry[] = [];
  for (const lotId of lotIds) {
    const created: string[] = [];
    const skipped: string[] = [];
    let currentMonth: Record<string, unknown> | null = null;
    for (const ref of references) {
      if (taken.has(`${lotId}|${ref.period}`)) {
        skipped.push(ref.period);
        continue;
      }
      if (ref.period !== current) {
        toCreate.push({ lotId, ...ref, assignedOn: null });
        created.push(ref.period);
        continue;
      }
      const choice = currentFee(lotId);
      if (!choice) throw new UserError(CURRENT_FEE_REQUIRED, "currentFeeOption");
      if (choice.option === "manual" && choice.amount > ref.amount) {
        throw new UserError(
          `El monto de la cuota de este mes no puede superar la cuota completa (${formatCOP(ref.amount)}).`,
          "currentFeeAmount",
        );
      }
      const amount = currentFeeAmount(choice, ref.amount, today);
      currentMonth = { period: ref.period, option: choice.option, fullAmount: ref.amount, amount: amount ?? 0, assignedOn: today };
      if (amount !== null) {
        toCreate.push({ lotId, period: ref.period, amount, assemblyReference: ref.assemblyReference, assignedOn: today });
        created.push(ref.period);
      }
    }
    summaries.push({
      projectId,
      action: "lot.assignment_fees",
      entityType: "lot",
      entityId: lotId,
      after: { currentMonth, createdPeriods: created, skippedExisting: skipped },
    });
  }

  const rows =
    toCreate.length === 0
      ? []
      : await tx
          .insert(fees)
          .values(
            toCreate.map((f) => ({
              projectId,
              lotId: f.lotId,
              period: f.period,
              kind: "ordinary" as const,
              amount: f.amount,
              assemblyReference: f.assemblyReference,
              assignedOn: f.assignedOn,
              createdBy: session.authUserId,
            })),
          )
          // Respaldo del índice único: una cuota existente no se toca ni se duplica.
          .onConflictDoNothing({ target: [fees.projectId, fees.lotId, fees.period], where: sql`kind = 'ordinary'` })
          .returning({
            id: fees.id,
            lotId: fees.lotId,
            period: fees.period,
            amount: fees.amount,
            assemblyReference: fees.assemblyReference,
            assignedOn: fees.assignedOn,
          });

  await recordAudit(
    tx,
    session,
    ...rows.map((fee) => ({
      projectId,
      action: "fee.created",
      entityType: "fee" as const,
      entityId: fee.id,
      after: {
        source: "lot_assignment",
        lotId: fee.lotId,
        period: fee.period,
        kind: "ordinary",
        amount: fee.amount,
        assemblyReference: fee.assemblyReference,
        assignedOn: fee.assignedOn,
      },
    })),
    ...summaries,
  );
  return rows.length;
}
