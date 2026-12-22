import "server-only";

import { randomUUID } from "node:crypto";

import Decimal from "decimal.js";
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lte, sql, type SQL } from "drizzle-orm";

import type { FeeKind, GeneratedFeeKind } from "@/config/fees";
import { PAGE_SIZE } from "@/config/lots";
import { WRITE_ROLES } from "@/config/roles";
import { adjustments, feeDayCorrections, feeMonths, fees, lotResidents, lots, projects, residents } from "@/db/schema";
import { periodOf } from "@/lib/current-fee";
import { formatPeriodDay, toBogotaDay, todayInBogota } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import {
  type FeeFilters,
  type FeeGenerationConfirmInput,
  type FeeGenerationInput,
  type FeeGroupKey,
  type FeeMonthEditConfirmInput,
  type FeeMonthEditInput,
  type FineInput,
} from "@/lib/validation/fees";

import { toSafeInteger } from "./db-values";
import { insertFeesSkippingExistingOrdinary } from "./fee-insert";
import { naturalOrder } from "./lots";
import { applyManualAdjustment, planFeeAdjustment } from "./adjustments";

import { type AuditEntry, recordAudit } from "./audit";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { uniqueViolation, UserError } from "./errors";
import { feeDates } from "./payments/late-interest";
import { assertRole } from "./session";
import { inTransaction } from "./transaction";

/**
 * Generación de cuotas desde el panel. El proyecto sale
 * siempre de la sesión. Reciben cuota los lotes con residente asignado (no
 * dado de baja), en cada mes elegido, todos con el mismo valor, que escribe
 * la administración (lo aprobó la asamblea).
 *
 * - Ordinaria: una sola por proyecto y mes (`fee_months`, único por proyecto y
 *   periodo). Si algún mes elegido ya la tiene, se rechaza todo; se comprueba
 *   dentro de la transacción. Su valor se cambia con `editFeeMonth`.
 * - Extraordinaria: puede haber varias en un periodo; todas se crean.
 *
 * La confirmación lleva el número de cuotas nuevas que mostró la vista previa:
 * si cambió, no se genera nada.
 */

/** Filas por `insert`: lejos del límite de parámetros de Postgres. */
const CHUNK = 1_000;

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

export type FeeGenerationPreview = {
  /** Meses elegidos (`YYYY-MM-01`), en orden. */
  periods: string[];
  kind: GeneratedFeeKind;
  amount: number;
  /** Número de meses elegidos. */
  months: number;
  /** Lotes con residente activo: los que reciben cuota. */
  lots: number;
  /** Cuotas que se crearán al confirmar. */
  newFees: number;
  /** Ordinaria: cuotas que ya existían (lote y mes) y se omiten. Extraordinaria: 0. */
  skippedFees: number;
  /** Valor total de lo que se generará: valor × cuotas nuevas. */
  totalAmount: number;
  /** Meses elegidos cuyo último día sin mora ya pasó: esas cuotas nacen vencidas (solo la ordinaria). */
  overdueMonths: number;
};

export type FeeGenerationResult = {
  generationId: string;
  created: number;
  /** Cuotas omitidas porque ya existían (0 en extraordinarias). */
  skipped: number;
  totalAmount: number;
};

/** Ids de los lotes del proyecto con residente activo, en orden. */
async function lotsWithResident(db: Db, projectId: string, lock: boolean): Promise<string[]> {
  const query = db
    .select({ id: lotResidents.lotId })
    .from(lotResidents)
    .innerJoin(
      residents,
      and(eq(residents.projectId, lotResidents.projectId), eq(residents.id, lotResidents.residentId)),
    )
    .where(and(eq(lotResidents.projectId, projectId), isNull(residents.deletedAt)))
    .orderBy(asc(lotResidents.lotId));
  // Bloquea la asignación y la baja mientras se generan: la lista no cambia a mitad.
  // `for update`: MariaDB no admite `for share` (ni `of`); bloquea las filas leídas de las dos tablas.
  const rows = lock ? await query.for("update") : await query;
  return rows.map((r) => r.id);
}

type Plan = {
  periods: string[];
  lotIds: string[];
  /** Pares (lote, periodo) que se crearán. */
  targets: { lotId: string; period: string }[];
  skipped: number;
};

/** «Diciembre de 2026, enero de 2027 y febrero de 2027». */
function monthsList(periods: readonly string[]): string {
  const names = periods.map((p, i) => (i === 0 ? formatPeriodDay(p) : formatPeriodDay(p).toLowerCase()));
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} y ${names.at(-1)}`;
}

/** Rechaza la ordinaria si algún mes elegido ya tiene su definición (una por proyecto y mes). */
async function assertMonthsFree(db: Db, projectId: string, periods: readonly string[]): Promise<void> {
  const taken = await db
    .select({ period: feeMonths.period })
    .from(feeMonths)
    .where(and(eq(feeMonths.projectId, projectId), inArray(feeMonths.period, [...periods])))
    .orderBy(asc(feeMonths.period));
  if (taken.length === 0) return;
  const list = monthsList(taken.map((t) => t.period));
  throw new UserError(
    `${list} ya ${taken.length === 1 ? "tiene" : "tienen"} cuota ordinaria: solo puede haber una por mes. Elige otros meses o edita el monto en la lista.`,
    "periods",
  );
}

/** Qué cuotas se crearían: cada lote con residente × cada mes, menos las ordinarias que ya existen. */
async function planGeneration(db: Db, projectId: string, input: FeeGenerationInput, lock: boolean): Promise<Plan> {
  const { periods } = input;
  if (input.kind === "ordinary") await assertMonthsFree(db, projectId, periods);
  const lotIds = await lotsWithResident(db, projectId, lock);
  const existing =
    input.kind !== "ordinary" || lotIds.length === 0
      ? []
      : await db
          .select({ lotId: fees.lotId, period: fees.period })
          .from(fees)
          .where(
            and(
              eq(fees.projectId, projectId),
              eq(fees.kind, "ordinary"),
              inArray(fees.period, periods),
              inArray(fees.lotId, lotIds),
            ),
          );
  const taken = new Set(existing.map((r) => `${r.lotId}|${r.period}`));
  const targets = periods.flatMap((period) =>
    lotIds.filter((lotId) => !taken.has(`${lotId}|${period}`)).map((lotId) => ({ lotId, period })),
  );
  return { periods, lotIds, targets, skipped: taken.size };
}

async function projectFeeDays(db: Db, projectId: string) {
  const [[project], corrections] = await Promise.all([
    db
      .select({ dueDay: projects.feeDueDay, graceDay: projects.feeGraceDay })
      .from(projects)
      .where(eq(projects.id, projectId)),
    db
      .select({ from: feeDayCorrections.effectiveFrom, dueDay: feeDayCorrections.dueDay, graceDay: feeDayCorrections.graceDay })
      .from(feeDayCorrections)
      .where(eq(feeDayCorrections.projectId, projectId))
      .orderBy(asc(feeDayCorrections.effectiveFrom), asc(feeDayCorrections.recordedAt)),
  ]);
  if (!project) throw new UserError("El proyecto no existe.");
  return { ...project, feeDayCorrections: corrections };
}

function assertCanGenerate(session: ProjectSession): void {
  assertRole(session, WRITE_ROLES);
}

/** Vista previa: meses, lotes, cuotas nuevas, omitidas por existir y valor total. No escribe nada. */
export async function previewFeeGeneration(
  db: Db,
  session: ProjectSession,
  input: FeeGenerationInput,
  today: string = todayInBogota(),
): Promise<FeeGenerationPreview> {
  assertCanGenerate(session);
  const [plan, days] = await Promise.all([
    planGeneration(db, session.projectId, input, false),
    projectFeeDays(db, session.projectId),
  ]);
  const overdueMonths =
    input.kind === "ordinary" ? plan.periods.filter((period) => feeDates(period, days).graceUntil < today).length : 0;
  return {
    periods: input.periods,
    kind: input.kind,
    amount: input.amount,
    months: plan.periods.length,
    lots: plan.lotIds.length,
    newFees: plan.targets.length,
    skippedFees: plan.skipped,
    totalAmount: input.amount * plan.targets.length,
    overdueMonths,
  };
}

/**
 * Genera las cuotas de los meses elegidos en una sola transacción, con una
 * entrada en `audit_log` por cuota creada y una de la generación (actor, meses, valor y
 * número de cuotas).
 */
export async function generateFees(
  db: Db,
  session: ProjectSession,
  input: FeeGenerationConfirmInput,
): Promise<FeeGenerationResult> {
  assertCanGenerate(session);
  const { expectedNewFees, ...data } = input;
  const generationId = randomUUID();

  return inTransaction(db, async (tx) => {
    // Una generación a la vez por proyecto: la vista previa y lo generado coinciden.
    const [project] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, session.projectId))
      .for("update");
    if (!project) throw new UserError("El proyecto no existe.");

    const plan = await planGeneration(tx, session.projectId, data, true);
    if (plan.lotIds.length === 0) {
      throw new UserError("El proyecto no tiene lotes con residente asignado: no hay a quién generar cuotas.");
    }
    if (plan.targets.length !== expectedNewFees) {
      throw new UserError("Las cuotas cambiaron desde la vista previa. Revisa la vista previa de nuevo antes de confirmar.");
    }

    if (data.kind === "ordinary") {
      // La definición de cada mes; el índice único (proyecto, mes) respalda la comprobación de arriba.
      try {
        await tx.insert(feeMonths).values(
          plan.periods.map((period) => ({
            projectId: session.projectId,
            period,
            amount: data.amount,
            assemblyReference: data.assemblyReference,
            createdBy: session.authUserId,
          })),
        );
      } catch (error) {
        if (uniqueViolation(error) === "fee_months_project_period_unique") {
          throw new UserError("Uno de los meses ya tiene cuota ordinaria: solo puede haber una por mes.", "periods");
        }
        throw error;
      }
    }

    const created: { id: string; lotId: string; period: string }[] = [];
    for (const part of chunks(plan.targets)) {
      // Ids generados aquí: MariaDB no tiene `returning` en Drizzle.
      const values = part.map(({ lotId, period }) => ({
        id: randomUUID(),
        projectId: session.projectId,
        lotId,
        period,
        kind: data.kind,
        amount: data.amount,
        assemblyReference: data.assemblyReference,
        createdBy: session.authUserId,
      }));
      if (data.kind === "ordinary") {
        // Respaldo del índice único: una cuota existente no se toca ni se duplica.
        created.push(...(await insertFeesSkippingExistingOrdinary(tx, values)));
      } else {
        await tx.insert(fees).values(values);
        created.push(...values);
      }
    }

    const details = {
      generationId,
      periods: data.periods,
      kind: data.kind,
      amount: data.amount,
      assemblyReference: data.assemblyReference,
    };
    const entries: AuditEntry[] = created.map((fee) => ({
      projectId: session.projectId,
      action: "fee.created",
      entityType: "fee",
      entityId: fee.id,
      after: { ...details, lotId: fee.lotId, period: fee.period },
    }));
    const skipped = data.kind === "ordinary" ? plan.periods.length * plan.lotIds.length - created.length : 0;
    const totalAmount = data.amount * created.length;
    entries.push({
      projectId: session.projectId,
      action: "fees.generated",
      entityType: "fee_generation",
      entityId: generationId,
      after: { ...details, months: plan.periods.length, lots: plan.lotIds.length, created: created.length, skipped, totalAmount },
    });
    for (const part of chunks(entries)) await recordAudit(tx, session, ...part);
    return { generationId, created: created.length, skipped, totalAmount };
  });
}

export type FeeGenerationOptions = {
  /** Lotes del proyecto con residente: los que reciben la cuota. */
  lots: number;
  /** Meses (`2027-01`) que ya tienen la cuota ordinaria, del más antiguo al más reciente. */
  occupiedMonths: string[];
};

/**
 * Meses del proyecto de la sesión que ya tienen la ordinaria, para que el
 * formulario no los ofrezca, y cuántos lotes tienen residente. La generación
 * los vuelve a validar (`assertMonthsFree`): esto solo evita ofrecerlos.
 */
export async function listFeeGenerationOptions(db: Db, session: ProjectSession): Promise<FeeGenerationOptions> {
  assertCanGenerate(session);
  const [lotIds, defined] = await Promise.all([
    lotsWithResident(db, session.projectId, false),
    db
      .select({ period: feeMonths.period })
      .from(feeMonths)
      .where(eq(feeMonths.projectId, session.projectId))
      .orderBy(asc(feeMonths.period)),
  ]);
  return { lots: lotIds.length, occupiedMonths: defined.map((d) => d.period.slice(0, 7)) };
}

/**
 * Registra una multa a un lote vendido del proyecto de la sesión. Puede haber
 * varias por lote y periodo; no genera mora. Queda en `audit_log`.
 */
export async function recordFine(db: Db, session: ProjectSession, input: FineInput): Promise<{ id: string }> {
  assertCanGenerate(session);
  return inTransaction(db, async (tx) => {
    const [lot] = await tx
      .select({ id: lots.id, status: lots.status })
      .from(lots)
      .where(
        and(
          eq(lots.projectId, session.projectId),
          eq(lots.blockNumber, input.blockNumber),
          eq(lots.lotNumber, input.lotNumber),
        ),
      )
      // MariaDB no admite `for share`: el lote no cambia de estado mientras se registra la multa.
      .for("update");
    if (!lot) throw new UserError("Ese lote no existe en este proyecto.", "lotNumber");
    if (lot.status !== "sold") {
      throw new UserError("Ese lote está disponible (sin vender): solo los lotes vendidos reciben multas.", "lotNumber");
    }
    // Id generado aquí: MariaDB no tiene `returning` en Drizzle.
    const fine = { id: randomUUID() };
    await tx.insert(fees).values({
      id: fine.id,
      projectId: session.projectId,
      lotId: lot.id,
      period: input.period,
      kind: "fine",
      amount: input.amount,
      assemblyReference: input.reference,
      reason: input.reason,
      createdBy: session.authUserId,
    });
    await recordAudit(tx, session, {
      projectId: session.projectId,
      action: "fee.created",
      entityType: "fee",
      entityId: fine.id,
      after: {
        lotId: lot.id,
        period: input.period,
        kind: "fine",
        amount: input.amount,
        assemblyReference: input.reference,
        reason: input.reason,
      },
    });
    return fine;
  });
}

/**
 * Una fila de la tabla. Ordinaria: todas las cuotas del mes, con el valor
 * vigente del mes (`fee_months`). Extraordinaria y multa: las del mes con el
 * mismo tipo y valor.
 */
export type FeeGroupRow = {
  /** `periodo|tipo|valor`: único en la página. */
  id: string;
  period: string;
  kind: FeeKind;
  /** Valor por lote: el vigente del mes (ordinaria) o el generado. */
  amount: number;
  /** Ordinaria del mes en curso o futuro: se puede editar su monto. */
  editable: boolean;
  /** Número de lotes (cuotas) del grupo. */
  lots: number;
  /** Suma de las cuotas con sus ajustes manuales. */
  totalAmount: number;
};

/** Cuota de un grupo desplegado: su lote y el enlace a su detalle (ajustes). */
export type FeeGroupItem = {
  id: string;
  blockNumber: string;
  lotNumber: string;
  /** Valor con que se generó. */
  amount: number;
  /** Valor más sus ajustes manuales. */
  adjustedAmount: number;
  assemblyReference: string;
  /** Motivo (solo multas). */
  reason: string | null;
};

/** Valor de una cuota más sus ajustes manuales (`sum` de bigint es decimal: se lee con `toSafeInteger`). */
const adjustedAmount = sql`(${fees.amount} + coalesce((select sum(${adjustments.amount}) from ${adjustments}
  where ${adjustments.projectId} = ${fees.projectId} and ${adjustments.feeId} = ${fees.id}), 0))`;

function whereFees(projectId: string, filters: FeeFilters): SQL | undefined {
  const conditions = [eq(fees.projectId, projectId)];
  if (filters.from) conditions.push(gte(fees.period, filters.from));
  if (filters.to) conditions.push(lte(fees.period, filters.to));
  if (filters.kind) conditions.push(eq(fees.kind, filters.kind));
  return and(...conditions);
}

/**
 * Meses (`2026-12-01`) que tienen alguna cuota en el proyecto de la sesión, del
 * más antiguo al más reciente: las opciones del filtro de la tabla.
 */
export async function listFeePeriods(db: Db, session: ProjectSession): Promise<string[]> {
  const rows = await db
    .selectDistinct({ period: fees.period })
    .from(fees)
    .where(eq(fees.projectId, session.projectId))
    .orderBy(asc(fees.period));
  return rows.map((r) => r.period);
}

/**
 * Cuotas del proyecto de la sesión agrupadas por mes, tipo y valor, paginadas.
 * Todos los roles del panel las ven.
 */
export async function listFeeGroups(
  db: Db,
  session: ProjectSession,
  filters: FeeFilters,
  today: string = todayInBogota(),
): Promise<{ rows: FeeGroupRow[]; total: number; page: number }> {
  const where = whereFees(session.projectId, filters);
  // La ordinaria se agrupa solo por mes (una por mes); las demás, también por valor.
  const groupAmount = sql<number>`case when ${fees.kind} = 'ordinary' then 0 else ${fees.amount} end`;
  const groups = db
    .select({ period: fees.period })
    .from(fees)
    .where(where)
    .groupBy(fees.period, fees.kind, groupAmount)
    .as("groups");
  const [totals] = await db.select({ total: count() }).from(groups);
  const total = totals?.total ?? 0;
  const page = Math.min(filters.page, Math.max(1, Math.ceil(total / PAGE_SIZE)));
  const rows = await db
    .select({
      period: fees.period,
      kind: fees.kind,
      key: groupAmount.mapWith(toSafeInteger),
      // Ordinaria: el valor vigente del mes (su definición).
      amount: sql<number>`case when ${fees.kind} = 'ordinary' then max(${feeMonths.amount})
        else max(${fees.amount}) end`.mapWith(toSafeInteger),
      lots: count(),
      totalAmount: sql`sum(${adjustedAmount})`.mapWith(toSafeInteger),
    })
    .from(fees)
    .leftJoin(feeMonths, and(eq(feeMonths.projectId, fees.projectId), eq(feeMonths.period, fees.ordinaryPeriod)))
    .where(where)
    .groupBy(fees.period, fees.kind, groupAmount)
    .orderBy(desc(fees.period), asc(fees.kind), desc(groupAmount))
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);
  const current = periodOf(today);
  return {
    rows: rows.map(({ key, ...r }) => ({
      id: `${r.period}|${r.kind}|${key}`,
      ...r,
      editable: r.kind === "ordinary" && r.period >= current,
    })),
    total,
    page,
  };
}

/** Tope de cuotas de un grupo desplegado: más que los lotes de cualquier proyecto. */
const GROUP_ITEMS_LIMIT = 5_000;

/** Cuotas de un grupo (mes, tipo y valor; la ordinaria, solo mes) del proyecto de la sesión, por manzana y lote. */
export async function listFeeGroupItems(db: Db, session: ProjectSession, group: FeeGroupKey): Promise<FeeGroupItem[]> {
  return db
    .select({
      id: fees.id,
      blockNumber: lots.blockNumber,
      lotNumber: lots.lotNumber,
      amount: fees.amount,
      adjustedAmount: sql`${adjustedAmount}`.mapWith(toSafeInteger),
      assemblyReference: fees.assemblyReference,
      reason: fees.reason,
    })
    .from(fees)
    .innerJoin(lots, and(eq(lots.projectId, fees.projectId), eq(lots.id, fees.lotId)))
    .where(
      and(
        eq(fees.projectId, session.projectId),
        eq(fees.period, group.period),
        eq(fees.kind, group.kind),
        // Ordinaria: una por mes, aunque algún lote la tenga con otro valor (proporcional o manual).
        group.kind === "ordinary" ? undefined : eq(fees.amount, group.amount),
      ),
    )
    .orderBy(
      // Orden natural de manzana y lote: 2 antes que 10.
      ...naturalOrder,
      desc(fees.createdAt),
      fees.id,
    )
    .limit(GROUP_ITEMS_LIMIT);
}

const DecimalHalfUp = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export type FeeMonthEditPreview = {
  period: string;
  previousAmount: number;
  newAmount: number;
  /** Lotes con la ordinaria del mes: los que reciben un ajuste (o ninguno si la diferencia redondea a 0). */
  lots: number;
  /** Lotes que ya pagaron todo el capital de esa cuota; null si falta un parámetro de mora para saberlo. */
  paidLots: number | null;
  /** Suma de los ajustes (positiva sube la deuda). */
  totalDifference: number;
  /** Saldo a favor total que dejarán los ajustes negativos sobre cuotas ya pagadas. */
  credit: number;
};

type MonthEditItem = { feeId: string; lotId: string; difference: number };

/**
 * Ajuste de cada lote al pasar el mes de `previous` a `next`: su valor derivado
 * del mes (valor generado + ajustes de cambios anteriores del mes) se escala en
 * la misma proporción, redondeado una sola vez al peso. Una cuota completa recibe
 * la diferencia exacta; una proporcional o manual, la proporcional. Los ajustes
 * manuales a la cuota no se escalan.
 */
export function monthChangeDifference(derived: number, previous: number, next: number): number {
  const target = new DecimalHalfUp(derived).times(next).dividedBy(previous).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  return target.toNumber() - derived;
}

/** Valida el mes y calcula el ajuste de cada lote. En una transacción, bloquea la definición del mes. */
async function planMonthEdit(db: Db, session: ProjectSession, input: FeeMonthEditInput, today: string, lock: boolean) {
  if (input.period < periodOf(today)) {
    throw new UserError(
      `${formatPeriodDay(input.period)} ya pasó: solo se puede editar el monto del mes en curso y de los futuros.`,
    );
  }
  const query = db
    .select({ id: feeMonths.id, amount: feeMonths.amount })
    .from(feeMonths)
    .where(and(eq(feeMonths.projectId, session.projectId), eq(feeMonths.period, input.period)));
  const [month] = lock ? await query.for("update") : await query;
  if (!month) throw new UserError(`${formatPeriodDay(input.period)} no tiene cuota ordinaria en este proyecto.`);
  if (month.amount === input.amount) {
    throw new UserError(`El monto nuevo es igual al actual (${formatCOP(month.amount)}).`, "amount");
  }

  const monthAdjustments = db
    .select({ total: sql`coalesce(sum(${adjustments.amount}), 0)` })
    .from(adjustments)
    .where(
      and(
        eq(adjustments.projectId, fees.projectId),
        eq(adjustments.feeId, fees.id),
        isNotNull(adjustments.feeMonthId),
      ),
    );
  const rows = await db
    .select({
      feeId: fees.id,
      lotId: fees.lotId,
      derived: sql`(${fees.amount} + (${monthAdjustments}))`.mapWith(toSafeInteger),
    })
    .from(fees)
    .where(and(eq(fees.projectId, session.projectId), eq(fees.kind, "ordinary"), eq(fees.period, input.period)))
    .orderBy(asc(fees.lotId));
  const items: MonthEditItem[] = rows.map((r) => ({
    feeId: r.feeId,
    lotId: r.lotId,
    difference: monthChangeDifference(r.derived, month.amount, input.amount),
  }));
  return { month, items };
}

function assertCanEditMonth(session: ProjectSession): void {
  assertRole(session, WRITE_ROLES);
}

/**
 * Vista previa del cambio de monto de un mes: monto anterior y nuevo, lotes
 * afectados, cuántos ya pagaron esa cuota y el saldo a favor que dejaría. No escribe nada.
 */
export async function previewFeeMonthEdit(
  db: Db,
  session: ProjectSession,
  input: FeeMonthEditInput,
  now: Date = new Date(),
): Promise<FeeMonthEditPreview> {
  assertCanEditMonth(session);
  const today = toBogotaDay(now);
  const { month, items } = await planMonthEdit(db, session, input, today, false);
  let paidLots: number | null = 0;
  let credit = 0;
  for (const item of items) {
    const plan = await planFeeAdjustment(
      db,
      { projectId: session.projectId, lotId: item.lotId },
      // Con diferencia 0 igual se consulta lo pagado: +1 no deja saldo a favor.
      { feeId: item.feeId, amount: item.difference === 0 ? 1 : item.difference },
      today,
    );
    if (item.difference !== 0) credit += plan.credit;
    if (plan.paidCapital === null) paidLots = null;
    else if (paidLots !== null && plan.capitalBefore > 0 && plan.paidCapital >= plan.capitalBefore) paidLots++;
  }
  return {
    period: input.period,
    previousAmount: month.amount,
    newAmount: input.amount,
    lots: items.length,
    paidLots,
    totalDifference: items.reduce((sum, i) => sum + i.difference, 0),
    credit,
  };
}

/**
 * Cambia el monto de la cuota ordinaria de un mes (en curso o futuro), en una
 * sola transacción: guarda el nuevo valor en la definición del mes (lo usan los
 * lotes que se asignen después) y crea un ajuste por lote con la diferencia,
 * con motivo «Cambio de cuota de <mes>». Las cuotas de los lotes no se tocan.
 * Si el ajuste es negativo y la cuota ya estaba pagada, queda saldo a favor
 * (reglas de `applyManualAdjustment`). `expectedLots`: los que mostró la vista previa.
 */
export async function editFeeMonth(
  db: Db,
  session: ProjectSession,
  input: FeeMonthEditConfirmInput,
  now: Date = new Date(),
): Promise<{ adjusted: number; totalDifference: number; credit: number }> {
  assertCanEditMonth(session);
  const today = toBogotaDay(now);
  const { expectedLots, ...data } = input;

  return inTransaction(db, async (tx) => {
    // A la par de la generación y de la asignación de lotes (que también bloquean el proyecto).
    await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, session.projectId)).for("update");
    // Antes de leer cuotas y pagos, los lotes del mes, en orden: en REPEATABLE READ la
    // instantánea se fija en la primera lectura sin bloqueo, y debe incluir los pagos que
    // terminaron mientras se esperaba el bloqueo (un pago bloquea el mismo lote).
    await tx
      .select({ id: lots.id })
      .from(lots)
      .where(
        and(
          eq(lots.projectId, session.projectId),
          inArray(
            lots.id,
            tx
              .select({ lotId: fees.lotId })
              .from(fees)
              .where(
                and(eq(fees.projectId, session.projectId), eq(fees.kind, "ordinary"), eq(fees.period, data.period)),
              ),
          ),
        ),
      )
      .orderBy(asc(lots.id))
      .for("update");
    const { month, items } = await planMonthEdit(tx, session, data, today, true);
    if (items.length !== expectedLots) {
      throw new UserError("Los lotes del mes cambiaron desde la vista previa. Revisa el cambio de nuevo.");
    }

    const reason = `Cambio de cuota de ${formatPeriodDay(data.period).toLowerCase()}`;
    let adjusted = 0;
    let credit = 0;
    for (const item of items) {
      if (item.difference === 0) continue;
      const result = await applyManualAdjustment(
        tx,
        session,
        { feeId: item.feeId, lotId: item.lotId, amount: item.difference, reason, feeMonthId: month.id },
        now,
      );
      adjusted++;
      credit += result.credit;
    }

    await tx
      .update(feeMonths)
      .set({ amount: data.amount, updatedAt: now })
      .where(and(eq(feeMonths.projectId, session.projectId), eq(feeMonths.id, month.id)));
    const totalDifference = items.reduce((sum, i) => sum + i.difference, 0);
    await recordAudit(tx, session, {
      projectId: session.projectId,
      action: "fee_month.updated",
      entityType: "fee_month",
      entityId: month.id,
      before: { period: data.period, amount: month.amount },
      after: { period: data.period, amount: data.amount, lots: items.length, adjustedLots: adjusted, totalDifference, credit },
    });
    return { adjusted, totalDifference, credit };
  });
}
