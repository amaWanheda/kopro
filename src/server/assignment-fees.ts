import "server-only";

import { and, asc, eq, gte, inArray } from "drizzle-orm";

import { extraordinaryFees, feeMonths, fees, projects } from "@/db/schema";
import { currentFeeAmount, periodOf, type CurrentFeeChoice } from "@/lib/current-fee";
import { formatCOP } from "@/lib/money";

import { insertFeesSkippingExisting } from "./fee-insert";
import { type AuditEntry, recordAudit } from "./audit";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { UserError } from "./errors";

/**
 * Cuotas de un lote que pasa a vendido (se asigna a un residente) cuando el
 * proyecto ya tiene cuotas generadas para el resto de lotes (alta, edición,
 * reactivación o importación), en la transacción de quien asigna. La misma regla
 * para la ordinaria y para cada extraordinaria:
 *
 * - Meses siguientes al mes en curso: la cuota completa de cada definición ya creada.
 * - Mes en curso, si ya tiene la cuota: según la elección de la administración
 *   (completa, proporcional, ninguna o un monto manual ≤ la completa). Sin
 *   elección no se guarda nada. La ordinaria lleva el día de la asignación: la
 *   mora no corre antes (la extraordinaria no genera mora).
 * - Meses anteriores: no se crean.
 *
 * El monto es el vigente en la definición (`fee_months` o `extraordinary_fees`):
 * si se corrigió, el nuevo. Si el lote ya tiene la cuota de una definición (de una
 * venta anterior), no se toca, no se duplica y no se pregunta.
 */

/** Cuota de referencia de un mes: la definición vigente del mes. */
export type ReferenceFee = {
  period: string;
  amount: number;
  assemblyReference: string | null;
};

/** Definición vigente de una extraordinaria. */
export type ReferenceExtraFee = ReferenceFee & { id: string; note: string };

/**
 * Meses con cuota ordinaria desde `fromPeriod`, con su valor vigente y su acta.
 * Con `lock`, lectura con bloqueo: ve el último valor confirmado aunque la
 * transacción ya haya fijado su instantánea antes.
 */
export async function referenceFees(db: Db, projectId: string, fromPeriod: string, lock = false): Promise<ReferenceFee[]> {
  const query = db
    .select({ period: feeMonths.period, amount: feeMonths.amount, assemblyReference: feeMonths.assemblyReference })
    .from(feeMonths)
    .where(and(eq(feeMonths.projectId, projectId), gte(feeMonths.period, fromPeriod)))
    .orderBy(asc(feeMonths.period));
  return lock ? query.for("update") : query;
}

/** Extraordinarias desde `fromPeriod`, con su valor y su nota vigentes, en orden de creación. */
export async function referenceExtraFees(
  db: Db,
  projectId: string,
  fromPeriod: string,
  lock = false,
): Promise<ReferenceExtraFee[]> {
  const query = db
    .select({
      id: extraordinaryFees.id,
      period: extraordinaryFees.period,
      amount: extraordinaryFees.amount,
      note: extraordinaryFees.note,
      assemblyReference: extraordinaryFees.assemblyReference,
    })
    .from(extraordinaryFees)
    .where(and(eq(extraordinaryFees.projectId, projectId), gte(extraordinaryFees.period, fromPeriod)))
    .orderBy(asc(extraordinaryFees.period), asc(extraordinaryFees.createdAt), asc(extraordinaryFees.id));
  return lock ? query.for("update") : query;
}

/** Cuota ordinaria del mes en curso ya generada en el proyecto (para avisar en el formulario), o null. */
export async function currentMonthFee(db: Db, projectId: string, today: string): Promise<ReferenceFee | null> {
  return (await currentMonthFees(db, projectId, today)).ordinary;
}

export type CurrentMonthFees = {
  period: string;
  /** Ordinaria del mes en curso, si ya está generada. */
  ordinary: ReferenceFee | null;
  /** Extraordinarias del mes en curso ya creadas, con su nota y su valor. */
  extraordinary: ReferenceExtraFee[];
};

/** Cuotas del mes en curso ya creadas en el proyecto: lo que el formulario pregunta al vender un lote. */
export async function currentMonthFees(db: Db, projectId: string, today: string): Promise<CurrentMonthFees> {
  const period = periodOf(today);
  const [ordinary, extraordinary] = await Promise.all([
    referenceFees(db, projectId, period),
    referenceExtraFees(db, projectId, period),
  ]);
  return {
    period,
    ordinary: ordinary.find((r) => r.period === period) ?? null,
    extraordinary: extraordinary.filter((r) => r.period === period),
  };
}

export type AssignmentFeeOptions = {
  /** Día de la asignación en Colombia (`2026-12-18`). */
  today: string;
  /** Elección para la cuota ordinaria del mes en curso de cada lote; `undefined` si no se eligió. */
  currentFee: (lotId: string) => CurrentFeeChoice | undefined;
  /** Elección para cada extraordinaria del mes en curso (por su definición); `undefined` si no se eligió. */
  extraordinaryFee?: (lotId: string, definitionId: string) => CurrentFeeChoice | undefined;
};

export const CURRENT_FEE_REQUIRED = "Este mes ya tiene cuota generada para los demás lotes: elige qué hacer con la de este lote.";

export const EXTRA_FEE_REQUIRED =
  "Este mes ya tiene cuotas extraordinarias para los demás lotes: elige qué hacer con cada una para este lote.";

type NewFee = {
  lotId: string;
  period: string;
  kind: "ordinary" | "extraordinary";
  amount: number;
  assemblyReference: string | null;
  assignedOn: string | null;
  extraordinaryFeeId: string | null;
};

/** Monto de la cuota del mes en curso según la elección; `null` = no aplica. Lanza si falta o supera la completa. */
function chosenAmount(
  choice: CurrentFeeChoice | undefined,
  full: number,
  today: string,
  fields: { required: string; option: string; amount: string },
): { choice: CurrentFeeChoice; amount: number | null } {
  if (!choice) throw new UserError(fields.required, fields.option);
  if (choice.option === "manual" && choice.amount > full) {
    throw new UserError(`El monto de la cuota de este mes no puede superar la cuota completa (${formatCOP(full)}).`, fields.amount);
  }
  return { choice, amount: currentFeeAmount(choice, full, today) };
}

/**
 * Crea las cuotas de los lotes recién asignados. Devuelve cuántas creó.
 * Lanza `UserError` si falta la elección del mes en curso (ordinaria o alguna
 * extraordinaria) o un monto manual supera la cuota completa: no se guarda nada.
 */
export async function createAssignmentFees(
  tx: Db,
  session: ProjectSession,
  lotIds: readonly string[],
  { today, currentFee, extraordinaryFee = () => undefined }: AssignmentFeeOptions,
): Promise<number> {
  if (lotIds.length === 0) return 0;
  const { projectId } = session;
  const current = periodOf(today);

  // Una a la vez con la generación y la corrección de cuotas (que también bloquean el proyecto).
  // Las definiciones, con bloqueo: el valor vigente aunque se haya corregido mientras se esperaba.
  await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for("update");
  const references = await referenceFees(tx, projectId, current, true);
  const extras = await referenceExtraFees(tx, projectId, current, true);
  if (references.length === 0 && extras.length === 0) return 0;

  const existing =
    references.length === 0
      ? []
      : await tx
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
  const existingExtras =
    extras.length === 0
      ? []
      : await tx
          .select({ lotId: fees.lotId, definitionId: fees.extraordinaryFeeId })
          .from(fees)
          .where(
            and(
              eq(fees.projectId, projectId),
              eq(fees.kind, "extraordinary"),
              inArray(fees.lotId, [...lotIds]),
              inArray(
                fees.extraordinaryFeeId,
                extras.map((e) => e.id),
              ),
            ),
          );
  const takenExtras = new Set(existingExtras.map((e) => `${e.lotId}|${e.definitionId}`));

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
      const base = { lotId, kind: "ordinary" as const, assemblyReference: ref.assemblyReference, extraordinaryFeeId: null };
      if (ref.period !== current) {
        toCreate.push({ ...base, period: ref.period, amount: ref.amount, assignedOn: null });
        created.push(ref.period);
        continue;
      }
      const { choice, amount } = chosenAmount(currentFee(lotId), ref.amount, today, {
        required: CURRENT_FEE_REQUIRED,
        option: "currentFeeOption",
        amount: "currentFeeAmount",
      });
      currentMonth = { period: ref.period, option: choice.option, fullAmount: ref.amount, amount: amount ?? 0, assignedOn: today };
      if (amount !== null) {
        toCreate.push({ ...base, period: ref.period, amount, assignedOn: today });
        created.push(ref.period);
      }
    }

    const extraCreated: string[] = [];
    const extraSkipped: string[] = [];
    const extraCurrent: Record<string, unknown>[] = [];
    for (const extra of extras) {
      if (takenExtras.has(`${lotId}|${extra.id}`)) {
        extraSkipped.push(extra.id);
        continue;
      }
      const base = {
        lotId,
        period: extra.period,
        kind: "extraordinary" as const,
        assemblyReference: extra.assemblyReference,
        assignedOn: null,
        extraordinaryFeeId: extra.id,
      };
      if (extra.period !== current) {
        toCreate.push({ ...base, amount: extra.amount });
        extraCreated.push(extra.id);
        continue;
      }
      const { choice, amount } = chosenAmount(extraordinaryFee(lotId, extra.id), extra.amount, today, {
        required: EXTRA_FEE_REQUIRED,
        option: `extraFeeOption.${extra.id}`,
        amount: `extraFeeAmount.${extra.id}`,
      });
      extraCurrent.push({ id: extra.id, period: extra.period, option: choice.option, fullAmount: extra.amount, amount: amount ?? 0 });
      if (amount !== null) {
        toCreate.push({ ...base, amount });
        extraCreated.push(extra.id);
      }
    }
    summaries.push({
      projectId,
      action: "lot.assignment_fees",
      entityType: "lot",
      entityId: lotId,
      after: {
        currentMonth,
        createdPeriods: created,
        skippedExisting: skipped,
        ...(extras.length > 0
          ? {
              extraordinary: {
                currentMonth: extraCurrent,
                createdDefinitions: extraCreated,
                skippedExisting: extraSkipped,
              },
            }
          : {}),
      },
    });
  }

  // Respaldo de los índices únicos: una cuota existente (ordinaria del mes o de la misma
  // extraordinaria) no se toca ni se duplica.
  const rows = await insertFeesSkippingExisting(
    tx,
    toCreate.map((f) => ({
      id: crypto.randomUUID(),
      projectId,
      lotId: f.lotId,
      period: f.period,
      kind: f.kind,
      amount: f.amount,
      assemblyReference: f.assemblyReference,
      assignedOn: f.assignedOn,
      extraordinaryFeeId: f.extraordinaryFeeId,
      createdBy: session.authUserId,
    })),
  );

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
        kind: fee.kind,
        amount: fee.amount,
        assemblyReference: fee.assemblyReference,
        assignedOn: fee.assignedOn ?? null,
        ...(fee.extraordinaryFeeId ? { extraordinaryFeeId: fee.extraordinaryFeeId } : {}),
      },
    })),
    ...summaries,
  );
  return rows.length;
}
