import "server-only";

import { randomUUID } from "node:crypto";

import Decimal from "decimal.js";
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lte, sql, type SQL } from "drizzle-orm";

import type { FeeKind, GeneratedFeeKind } from "@/config/fees";
import { PAGE_SIZE } from "@/config/lots";
import { WRITE_ROLES } from "@/config/roles";
import {
  adjustments,
  extraordinaryFees,
  feeDayCorrections,
  feeMonths,
  fees,
  lotResidents,
  lots,
  projects,
  residents,
} from "@/db/schema";
import { periodOf } from "@/lib/current-fee";
import { formatPeriodDay, toBogotaDay, todayInBogota } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import {
  type ExtraordinaryFeeEditConfirmInput,
  type ExtraordinaryFeeEditInput,
  type FeeFilters,
  type FeeGenerationConfirmInput,
  type FeeGenerationInput,
  type FeeGroupKey,
  type FeeMonthEditConfirmInput,
  type FeeMonthEditInput,
  type FineInput,
} from "@/lib/validation/fees";

import { toSafeInteger } from "./db-values";
import { insertFeesSkippingExisting } from "./fee-insert";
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
 * - Extraordinaria: puede haber varias en un periodo; cada una tiene su
 *   definición por mes (`extraordinary_fees`) con su nota obligatoria. Su valor
 *   y su nota se corrigen con `editExtraordinaryFee`.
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

    // Extraordinaria: una definición por mes elegido, todas con la misma nota.
    const definitions = new Map<string, string>();
    if (data.kind === "extraordinary") {
      for (const period of plan.periods) definitions.set(period, randomUUID());
      await tx.insert(extraordinaryFees).values(
        plan.periods.map((period) => ({
          id: definitions.get(period) ?? "",
          projectId: session.projectId,
          period,
          amount: data.amount,
          note: data.note ?? "",
          assemblyReference: data.assemblyReference,
          createdBy: session.authUserId,
        })),
      );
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
        extraordinaryFeeId: definitions.get(period) ?? null,
        createdBy: session.authUserId,
      }));
      if (data.kind === "ordinary") {
        // Respaldo del índice único: una cuota existente no se toca ni se duplica.
        created.push(...(await insertFeesSkippingExisting(tx, values)));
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
      ...(data.note === null ? {} : { note: data.note }),
    };
    const entries: AuditEntry[] = [...definitions].map(([period, id]) => ({
      projectId: session.projectId,
      action: "extraordinary_fee.created",
      entityType: "extraordinary_fee",
      entityId: id,
      after: { generationId, period, amount: data.amount, note: data.note, assemblyReference: data.assemblyReference },
    }));
    entries.push(
      ...created.map((fee) => ({
        projectId: session.projectId,
        action: "fee.created",
        entityType: "fee" as const,
        entityId: fee.id,
        after: {
          ...details,
          lotId: fee.lotId,
          period: fee.period,
          ...(definitions.has(fee.period) ? { extraordinaryFeeId: definitions.get(fee.period) } : {}),
        },
      })),
    );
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
 * vigente del mes (`fee_months`). Extraordinaria: las de su definición, con su
 * valor vigente y su nota. Multa: las del mes con el mismo valor.
 */
export type FeeGroupRow = {
  /** `periodo|tipo|valor` o, en la extraordinaria, `periodo|tipo|definición`: único en la página. */
  id: string;
  period: string;
  kind: FeeKind;
  /** Valor por lote: el vigente de la definición (ordinaria y extraordinaria) o el generado (multa). */
  amount: number;
  /** Definición de la extraordinaria; null en las demás. */
  definitionId: string | null;
  /** Nota de la extraordinaria (texto plano); null en las demás. */
  note: string | null;
  /** Ordinaria o extraordinaria del mes en curso o futuro: se puede corregir. */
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
  assemblyReference: string | null;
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
 * Cuotas del proyecto de la sesión agrupadas (ordinaria por mes, extraordinaria
 * por definición, multa por mes y valor), paginadas. Todos los roles del panel las ven.
 */
export async function listFeeGroups(
  db: Db,
  session: ProjectSession,
  filters: FeeFilters,
  today: string = todayInBogota(),
): Promise<{ rows: FeeGroupRow[]; total: number; page: number }> {
  const where = whereFees(session.projectId, filters);
  // La ordinaria se agrupa solo por mes (una por mes) y la extraordinaria por su definición (su
  // valor puede variar por lote: proporcional o manual); la multa, también por valor.
  const groupAmount = sql<number>`case when ${fees.kind} = 'fine' then ${fees.amount} else 0 end`;
  const groups = db
    .select({ period: fees.period })
    .from(fees)
    .where(where)
    .groupBy(fees.period, fees.kind, groupAmount, fees.extraordinaryFeeId)
    .as("groups");
  const [totals] = await db.select({ total: count() }).from(groups);
  const total = totals?.total ?? 0;
  const page = Math.min(filters.page, Math.max(1, Math.ceil(total / PAGE_SIZE)));
  const rows = await db
    .select({
      period: fees.period,
      kind: fees.kind,
      key: groupAmount.mapWith(toSafeInteger),
      definitionId: fees.extraordinaryFeeId,
      // Ordinaria y extraordinaria: el valor vigente de su definición.
      amount: sql<number>`case when ${fees.kind} = 'ordinary' then max(${feeMonths.amount})
        when ${fees.kind} = 'extraordinary' then max(${extraordinaryFees.amount})
        else max(${fees.amount}) end`.mapWith(toSafeInteger),
      note: sql<string | null>`max(${extraordinaryFees.note})`,
      lots: count(),
      totalAmount: sql`sum(${adjustedAmount})`.mapWith(toSafeInteger),
    })
    .from(fees)
    .leftJoin(feeMonths, and(eq(feeMonths.projectId, fees.projectId), eq(feeMonths.period, fees.ordinaryPeriod)))
    .leftJoin(
      extraordinaryFees,
      and(eq(extraordinaryFees.projectId, fees.projectId), eq(extraordinaryFees.id, fees.extraordinaryFeeId)),
    )
    .where(where)
    .groupBy(fees.period, fees.kind, groupAmount, fees.extraordinaryFeeId)
    // Varias extraordinarias del mismo mes: la más reciente primero.
    .orderBy(desc(fees.period), asc(fees.kind), desc(groupAmount), desc(sql`min(${fees.createdAt})`), asc(fees.extraordinaryFeeId))
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);
  const current = periodOf(today);
  return {
    rows: rows.map(({ key, ...r }) => ({
      id: `${r.period}|${r.kind}|${r.definitionId ?? key}`,
      ...r,
      editable: r.kind !== "fine" && r.period >= current,
    })),
    total,
    page,
  };
}

/** Tope de cuotas de un grupo desplegado: más que los lotes de cualquier proyecto. */
const GROUP_ITEMS_LIMIT = 5_000;

/**
 * Cuotas de un grupo del proyecto de la sesión (la ordinaria, por mes; la
 * extraordinaria, por su definición; la multa, por mes y valor), por manzana y lote.
 */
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
        // Ordinaria y extraordinaria: aunque algún lote la tenga con otro valor (proporcional o manual).
        group.kind === "ordinary"
          ? undefined
          : group.kind === "extraordinary"
            ? eq(fees.extraordinaryFeeId, group.definitionId ?? "")
            : eq(fees.amount, group.amount),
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

export type ExtraordinaryFeeEditPreview = Omit<FeeMonthEditPreview, "period"> & {
  definitionId: string;
  period: string;
  previousNote: string;
  newNote: string;
};

type ChangeItem = { feeId: string; lotId: string; difference: number };

/**
 * Ajuste de cada lote al pasar el mes de `previous` a `next`: su valor derivado
 * del mes (valor generado + ajustes de cambios anteriores del mes) se escala en
 * la misma proporción, redondeado una sola vez al peso. Una cuota completa recibe
 * la diferencia exacta; una proporcional o manual, la proporcional. Los ajustes
 * manuales a la cuota no se escalan. Igual para una extraordinaria.
 */
export function monthChangeDifference(derived: number, previous: number, next: number): number {
  const target = new DecimalHalfUp(derived).times(next).dividedBy(previous).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  return target.toNumber() - derived;
}

/**
 * Definición cuyo valor se corrige: la ordinaria de un mes (`fee_months`) o una
 * extraordinaria (`extraordinary_fees`). Las dos siguen las mismas reglas: solo
 * mes en curso o futuro, las cuotas no se tocan y cada lote recibe un ajuste con
 * la diferencia, enlazado a la definición que lo originó.
 */
type DefinitionRef = { kind: "ordinary"; period: string } | { kind: "extraordinary"; id: string };

type Definition = { id: string; period: string; amount: number; note: string | null };

/** Las cuotas de los lotes que nacieron de la definición, dentro del proyecto. */
function definitionFeesWhere(projectId: string, ref: DefinitionRef): SQL {
  const where =
    ref.kind === "ordinary"
      ? and(eq(fees.projectId, projectId), eq(fees.kind, "ordinary"), eq(fees.period, ref.period))
      : and(eq(fees.projectId, projectId), eq(fees.kind, "extraordinary"), eq(fees.extraordinaryFeeId, ref.id));
  return where ?? sql`false`;
}

async function loadDefinition(db: Db, projectId: string, ref: DefinitionRef, lock: boolean): Promise<Definition | undefined> {
  if (ref.kind === "ordinary") {
    const query = db
      .select({ id: feeMonths.id, period: feeMonths.period, amount: feeMonths.amount })
      .from(feeMonths)
      .where(and(eq(feeMonths.projectId, projectId), eq(feeMonths.period, ref.period)));
    const [month] = lock ? await query.for("update") : await query;
    return month ? { ...month, note: null } : undefined;
  }
  const query = db
    .select({
      id: extraordinaryFees.id,
      period: extraordinaryFees.period,
      amount: extraordinaryFees.amount,
      note: extraordinaryFees.note,
    })
    .from(extraordinaryFees)
    .where(and(eq(extraordinaryFees.projectId, projectId), eq(extraordinaryFees.id, ref.id)));
  const [definition] = lock ? await query.for("update") : await query;
  return definition;
}

const EXTRAORDINARY_NOT_FOUND = "La cuota extraordinaria no existe en este proyecto.";

function assertCurrentOrFuture(period: string, today: string, ref: DefinitionRef): void {
  if (period >= periodOf(today)) return;
  const what = ref.kind === "ordinary" ? "editar el monto" : "corregir la cuota";
  throw new UserError(`${formatPeriodDay(period)} ya pasó: solo se puede ${what} del mes en curso y de los futuros.`);
}

/**
 * Valida la definición (del proyecto, mes en curso o futuro) y calcula el ajuste
 * de cada lote al pasar a `amount`. En una transacción, bloquea la definición.
 * Con el mismo valor, las diferencias son 0 (la extraordinaria puede cambiar solo la nota).
 */
async function planDefinitionChange(
  db: Db,
  session: ProjectSession,
  ref: DefinitionRef,
  amount: number,
  today: string,
  lock: boolean,
): Promise<{ definition: Definition; items: ChangeItem[] }> {
  if (ref.kind === "ordinary") assertCurrentOrFuture(ref.period, today, ref);
  const definition = await loadDefinition(db, session.projectId, ref, lock);
  if (!definition) {
    throw new UserError(
      ref.kind === "ordinary"
        ? `${formatPeriodDay(ref.period)} no tiene cuota ordinaria en este proyecto.`
        : EXTRAORDINARY_NOT_FOUND,
    );
  }
  if (ref.kind === "extraordinary") assertCurrentOrFuture(definition.period, today, ref);

  // Valor derivado de la definición: el generado más los ajustes de sus cambios anteriores.
  const linked = ref.kind === "ordinary" ? isNotNull(adjustments.feeMonthId) : isNotNull(adjustments.extraordinaryFeeId);
  const changeAdjustments = db
    .select({ total: sql`coalesce(sum(${adjustments.amount}), 0)` })
    .from(adjustments)
    .where(and(eq(adjustments.projectId, fees.projectId), eq(adjustments.feeId, fees.id), linked));
  const rows = await db
    .select({
      feeId: fees.id,
      lotId: fees.lotId,
      derived: sql`(${fees.amount} + (${changeAdjustments}))`.mapWith(toSafeInteger),
    })
    .from(fees)
    .where(definitionFeesWhere(session.projectId, ref))
    .orderBy(asc(fees.lotId));
  const items = rows.map((r) => ({
    feeId: r.feeId,
    lotId: r.lotId,
    difference: amount === definition.amount ? 0 : monthChangeDifference(r.derived, definition.amount, amount),
  }));
  return { definition, items };
}

/** Lo que dejaría el cambio: cuántos lotes ya pagaron la cuota y el saldo a favor de los ajustes negativos. */
async function summarizeChange(
  db: Db,
  session: ProjectSession,
  items: readonly ChangeItem[],
  today: string,
): Promise<{ paidLots: number | null; credit: number }> {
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
  return { paidLots, credit };
}

/**
 * Bloqueos de un cambio de valor, antes de cualquier lectura: el proyecto (a la par
 * de la generación y de la venta de lotes, que también lo bloquean) y los lotes de
 * la definición, en orden. En REPEATABLE READ la instantánea se fija en la primera
 * lectura sin bloqueo, y debe incluir los pagos que terminaron mientras se esperaba
 * el bloqueo (un pago bloquea el mismo lote).
 */
async function lockDefinitionLots(tx: Db, projectId: string, ref: DefinitionRef): Promise<void> {
  await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for("update");
  await tx
    .select({ id: lots.id })
    .from(lots)
    .where(
      and(
        eq(lots.projectId, projectId),
        inArray(lots.id, tx.select({ lotId: fees.lotId }).from(fees).where(definitionFeesWhere(projectId, ref))),
      ),
    )
    .orderBy(asc(lots.id))
    .for("update");
}

/** Un ajuste por lote con su diferencia (reglas de `applyManualAdjustment`), enlazado a la definición. */
async function applyChange(
  tx: Db,
  session: ProjectSession,
  items: readonly ChangeItem[],
  reason: string,
  link: { feeMonthId: string } | { extraordinaryFeeId: string },
  now: Date,
): Promise<{ adjusted: number; credit: number }> {
  let adjusted = 0;
  let credit = 0;
  for (const item of items) {
    if (item.difference === 0) continue;
    const result = await applyManualAdjustment(
      tx,
      session,
      { feeId: item.feeId, lotId: item.lotId, amount: item.difference, reason, ...link },
      now,
    );
    adjusted++;
    credit += result.credit;
  }
  return { adjusted, credit };
}

const LOTS_CHANGED = "Los lotes de la cuota cambiaron desde la vista previa. Revisa el cambio de nuevo.";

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
  const ref = { kind: "ordinary", period: input.period } as const;
  const { definition, items } = await planDefinitionChange(db, session, ref, input.amount, today, false);
  if (definition.amount === input.amount) {
    throw new UserError(`El monto nuevo es igual al actual (${formatCOP(definition.amount)}).`, "amount");
  }
  return {
    period: input.period,
    previousAmount: definition.amount,
    newAmount: input.amount,
    lots: items.length,
    ...(await summarizeChange(db, session, items, today)),
    totalDifference: items.reduce((sum, i) => sum + i.difference, 0),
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
  const ref = { kind: "ordinary", period: data.period } as const;

  return inTransaction(db, async (tx) => {
    await lockDefinitionLots(tx, session.projectId, ref);
    const { definition: month, items } = await planDefinitionChange(tx, session, ref, data.amount, today, true);
    if (month.amount === data.amount) {
      throw new UserError(`El monto nuevo es igual al actual (${formatCOP(month.amount)}).`, "amount");
    }
    if (items.length !== expectedLots) {
      throw new UserError("Los lotes del mes cambiaron desde la vista previa. Revisa el cambio de nuevo.");
    }

    const reason = `Cambio de cuota de ${formatPeriodDay(data.period).toLowerCase()}`;
    const { adjusted, credit } = await applyChange(tx, session, items, reason, { feeMonthId: month.id }, now);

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

const NO_CHANGES = "No hay cambios: el valor y la nota son iguales a los actuales.";

/**
 * Vista previa de la corrección de una extraordinaria: valor y nota anteriores y
 * nuevos, lotes, cuántos ya pagaron y el saldo a favor que dejaría. No escribe nada.
 */
export async function previewExtraordinaryFeeEdit(
  db: Db,
  session: ProjectSession,
  input: ExtraordinaryFeeEditInput,
  now: Date = new Date(),
): Promise<ExtraordinaryFeeEditPreview> {
  assertCanEditMonth(session);
  const today = toBogotaDay(now);
  const ref = { kind: "extraordinary", id: input.id } as const;
  const { definition, items } = await planDefinitionChange(db, session, ref, input.amount, today, false);
  const previousNote = definition.note ?? "";
  if (definition.amount === input.amount && previousNote === input.note) throw new UserError(NO_CHANGES);
  const summary =
    definition.amount === input.amount ? { paidLots: 0, credit: 0 } : await summarizeChange(db, session, items, today);
  return {
    definitionId: definition.id,
    period: definition.period,
    previousAmount: definition.amount,
    newAmount: input.amount,
    previousNote,
    newNote: input.note,
    lots: items.length,
    ...summary,
    totalDifference: items.reduce((sum, i) => sum + i.difference, 0),
  };
}

/**
 * Corrige una extraordinaria (mes en curso o futuro) en una sola transacción, con
 * las mismas reglas que `editFeeMonth`: guarda el valor y la nota nuevos en su
 * definición (los usan los lotes que se vendan después) y, si el valor cambió,
 * crea un ajuste por lote con la diferencia, con motivo «Cambio de cuota
 * extraordinaria de <mes>». Si solo cambia la nota, no hay ajustes. Queda en
 * `audit_log` con antes y después. `expectedLots`: los que mostró la vista previa.
 */
export async function editExtraordinaryFee(
  db: Db,
  session: ProjectSession,
  input: ExtraordinaryFeeEditConfirmInput,
  now: Date = new Date(),
): Promise<{ adjusted: number; totalDifference: number; credit: number }> {
  assertCanEditMonth(session);
  const today = toBogotaDay(now);
  const { expectedLots, ...data } = input;
  const ref = { kind: "extraordinary", id: data.id } as const;

  return inTransaction(db, async (tx) => {
    await lockDefinitionLots(tx, session.projectId, ref);
    const { definition, items } = await planDefinitionChange(tx, session, ref, data.amount, today, true);
    const previousNote = definition.note ?? "";
    if (definition.amount === data.amount && previousNote === data.note) throw new UserError(NO_CHANGES);
    if (items.length !== expectedLots) throw new UserError(LOTS_CHANGED);

    const reason = `Cambio de cuota extraordinaria de ${formatPeriodDay(definition.period).toLowerCase()}`;
    const { adjusted, credit } = await applyChange(tx, session, items, reason, { extraordinaryFeeId: definition.id }, now);

    await tx
      .update(extraordinaryFees)
      .set({ amount: data.amount, note: data.note, updatedAt: now })
      .where(and(eq(extraordinaryFees.projectId, session.projectId), eq(extraordinaryFees.id, definition.id)));
    const totalDifference = items.reduce((sum, i) => sum + i.difference, 0);
    await recordAudit(tx, session, {
      projectId: session.projectId,
      action: "extraordinary_fee.updated",
      entityType: "extraordinary_fee",
      entityId: definition.id,
      before: { period: definition.period, amount: definition.amount, note: previousNote },
      after: {
        period: definition.period,
        amount: data.amount,
        note: data.note,
        lots: items.length,
        adjustedLots: adjusted,
        totalDifference,
        credit,
      },
    });
    return { adjusted, totalDifference, credit };
  });
}
