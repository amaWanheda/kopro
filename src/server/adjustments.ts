import "server-only";

import { and, asc, eq, sql } from "drizzle-orm";

import type { FeeKind } from "@/config/fees";
import { WRITE_ROLES } from "@/config/roles";
import { adjustments, extraordinaryFees, fees, lotCredits, lots, paymentAlerts } from "@/db/schema";
import { toBogotaDay, todayInBogota } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import type { ManualAdjustmentInput } from "@/lib/validation/adjustments";

import { recordAudit } from "./audit";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { toSafeInteger } from "./db-values";
import { UserError } from "./errors";
import { type LotStatement, lotStatement } from "./payments/balance";
import { LateInterestConfigError, MissingIbcError } from "./payments/late-interest";
import {
  BalanceUnavailableError,
  computeLotBalance,
  loadInterestTerms,
  loadLotCredits,
  loadLotLedger,
} from "./payments/lot-fees";
import { assertRole } from "./session";
import { inTransaction } from "./transaction";

/**
 * Ajustes manuales (`adjustments.kind = 'manual'`): la única forma de corregir
 * una cuota. Cambian su capital desde el origen, así que el saldo y la mora se
 * recalculan como si la cuota siempre hubiera tenido ese valor. Inmutables: una
 * corrección es otro ajuste.
 *
 * El capital no puede quedar por debajo de 0. Si un ajuste negativo deja el
 * capital o la mora ya pagados de la cuota por encima de lo recalculado desde el
 * origen, lo que sobra pasa a un solo saldo a favor del lote
 * (`lot_credits.adjustment_id`, con su desglose), con alerta para la
 * administración. Los pagos y su imputación no se tocan.
 */

const NOT_FOUND = "La cuota no existe en este proyecto.";

const sum = (items: readonly { capital: number; interest: number }[], key: "capital" | "interest") =>
  items.reduce((total, p) => total + p[key], 0);

type Scope = { projectId: string; lotId: string };
type FeeTotals = LotStatement["feeTotals"][number];

/** Lo que causaría un ajuste: capital antes y después y el saldo a favor que dejaría. */
export type AdjustmentPreview = {
  capitalBefore: number;
  capitalAfter: number;
  /** Capital pagado de más que pasa a saldo a favor. */
  creditCapital: number;
  /** Mora pagada de más que pasa a saldo a favor. */
  creditInterest: number;
  /** Saldo a favor total (capital + mora); 0 si no deja. */
  credit: number;
};

export type AdjustmentResult = AdjustmentPreview & { id: string };

type AdjustmentPlan = AdjustmentPreview & {
  feeId: string;
  /** Totales de la cuota a hoy, sin el ajuste y con él. Null si falta un parámetro de mora (solo en positivos). */
  before: FeeTotals | null;
  after: FeeTotals | null;
};

const MISSING_PARAMETER =
  "Falta un parámetro de mora (IBC de un mes) para recalcular la cuota. Complétalo en Mora e intenta de nuevo.";

/**
 * Calcula el ajuste sin escribir nada, con el mismo `lotStatement` del saldo:
 * el capital nuevo (nunca por debajo de 0) y, si es negativo, el capital y la
 * mora ya pagados que quedarían por encima de lo recalculado desde el origen.
 */
type PlanInput = Pick<ManualAdjustmentInput, "feeId" | "amount">;

async function planAdjustment(db: Db, scope: Scope, input: PlanInput, today: string): Promise<AdjustmentPlan> {
  const [ledger, credits, terms] = await Promise.all([
    loadLotLedger(db, scope),
    loadLotCredits(db, scope),
    loadInterestTerms(db, scope.projectId),
  ]);
  const fee = ledger.find((f) => f.id === input.feeId);
  if (!fee) throw new UserError(NOT_FOUND);

  const capitalBefore = fee.amount + fee.adjustments;
  const capitalAfter = capitalBefore + input.amount;
  if (capitalAfter < 0) {
    throw new UserError(
      `El capital de la cuota no puede quedar por debajo de $0. Lo máximo que se puede disminuir es ${formatCOP(capitalBefore)}.`,
      "amount",
    );
  }

  const adjusted = ledger.map((f) => (f.id === fee.id ? { ...f, adjustments: f.adjustments + input.amount } : f));
  let before: LotStatement;
  let after: LotStatement;
  try {
    before = lotStatement(ledger, today, terms, credits);
    after = lotStatement(adjusted, today, terms, credits);
  } catch (error) {
    if (!(error instanceof MissingIbcError || error instanceof LateInterestConfigError)) throw error;
    // Subir una cuota no deja nada pagado de más: se registra aunque falte el parámetro.
    if (input.amount > 0) {
      return { feeId: fee.id, capitalBefore, capitalAfter, creditCapital: 0, creditInterest: 0, credit: 0, before: null, after: null };
    }
    throw new UserError(MISSING_PARAMETER);
  }

  const totals = (statement: LotStatement) => statement.feeTotals.find((t) => t.feeId === fee.id) ?? null;
  // Solo un ajuste negativo deja algo pagado de más.
  const creditCapital = input.amount < 0 ? (after.overpaidCapital.find((o) => o.feeId === fee.id)?.amount ?? 0) : 0;
  const creditInterest = input.amount < 0 ? (after.overpaidInterest.find((o) => o.feeId === fee.id)?.amount ?? 0) : 0;
  return {
    feeId: fee.id,
    capitalBefore,
    capitalAfter,
    creditCapital,
    creditInterest,
    credit: creditCapital + creditInterest,
    before: totals(before),
    after: totals(after),
  };
}

/**
 * Lo que causaría un ajuste a una cuota del lote, para otros módulos (cambio
 * del valor del mes): capital antes y después, saldo a favor y lo ya pagado de
 * capital (`paidCapital`, null si falta un parámetro de mora en un ajuste positivo).
 */
export async function planFeeAdjustment(
  db: Db,
  scope: Scope,
  input: PlanInput,
  today: string,
): Promise<AdjustmentPreview & { paidCapital: number | null }> {
  const plan = await planAdjustment(db, scope, input, today);
  return { ...preview(plan), paidCapital: plan.before?.paidCapital ?? null };
}

const preview = ({ capitalBefore, capitalAfter, creditCapital, creditInterest, credit }: AdjustmentPlan): AdjustmentPreview => ({
  capitalBefore,
  capitalAfter,
  creditCapital,
  creditInterest,
  credit,
});

/**
 * Vista previa del ajuste para el aviso de confirmación: capital nuevo y saldo a
 * favor que generaría (capital y mora). No registra nada.
 */
export async function previewManualAdjustment(
  db: Db,
  session: ProjectSession,
  input: ManualAdjustmentInput,
  now: Date = new Date(),
): Promise<AdjustmentPreview> {
  assertRole(session, WRITE_ROLES);
  const scope = { projectId: session.projectId, lotId: input.lotId };
  const [lot] = await db
    .select({ id: lots.id })
    .from(lots)
    .where(and(eq(lots.projectId, scope.projectId), eq(lots.id, scope.lotId)));
  if (!lot) throw new UserError(NOT_FOUND);
  return preview(await planAdjustment(db, scope, input, toBogotaDay(now)));
}

/**
 * Registra un ajuste manual a una cuota del lote, en el proyecto de la sesión.
 * Rechaza el que deje el capital por debajo de 0. Si es negativo y deja capital
 * o mora ya pagados por encima de lo recalculado desde el origen, en la misma
 * transacción crea un solo saldo a favor por el sobrante (capital + mora,
 * disponible desde `now`) y su alerta. Con `expectedCredit` (lo que mostró la
 * vista previa), no registra nada si el saldo a favor ya no es ese.
 */
export async function recordManualAdjustment(
  db: Db,
  session: ProjectSession,
  input: ManualAdjustmentInput,
  now: Date = new Date(),
): Promise<AdjustmentResult> {
  assertRole(session, WRITE_ROLES);
  return inTransaction(db, (tx) => applyManualAdjustment(tx, session, input, now));
}

/**
 * Registra un ajuste manual dentro de la transacción de quien llama (mismas
 * reglas que `recordManualAdjustment`, que verifica los permisos). Con
 * `feeMonthId` o `extraordinaryFeeId`, el ajuste queda enlazado al cambio de
 * valor de la definición (ordinaria del mes o extraordinaria) que lo originó.
 */
export async function applyManualAdjustment(
  tx: Db,
  session: ProjectSession,
  input: ManualAdjustmentInput & { feeMonthId?: string; extraordinaryFeeId?: string },
  now: Date,
): Promise<AdjustmentResult> {
  const scope = { projectId: session.projectId, lotId: input.lotId };
  {
    // Un ajuste a la vez por lote, y nunca a la par de un pago del mismo lote. Antes de leer
    // cuotas y pagos: en REPEATABLE READ la instantánea se fija en la primera lectura sin
    // bloqueo, y debe incluir lo que el pago que tenía el lote dejó al terminar.
    const [lot] = await tx
      .select({ id: lots.id })
      .from(lots)
      .where(and(eq(lots.projectId, scope.projectId), eq(lots.id, scope.lotId)))
      .for("update");
    if (!lot) throw new UserError(NOT_FOUND);

    const plan = await planAdjustment(tx, scope, input, toBogotaDay(now));
    if (input.expectedCredit !== undefined && input.expectedCredit !== plan.credit) {
      throw new UserError(
        `El saldo a favor cambió desde la vista previa: ahora sería ${formatCOP(plan.credit)}. Revisa el ajuste de nuevo.`,
        "amount",
      );
    }

    // Ids generados aquí: MariaDB no tiene `returning` en Drizzle.
    const created = { id: crypto.randomUUID() };
    await tx.insert(adjustments).values({
      id: created.id,
      projectId: scope.projectId,
      lotId: scope.lotId,
      feeId: plan.feeId,
      kind: "manual",
      amount: input.amount,
      reason: input.reason,
      feeMonthId: input.feeMonthId ?? null,
      extraordinaryFeeId: input.extraordinaryFeeId ?? null,
      createdBy: session.authUserId,
    });

    // Capital y mora causada de la cuota a hoy, antes y después (mora null si falta un parámetro).
    await recordAudit(tx, session, {
      projectId: scope.projectId,
      action: "adjustment.created",
      entityType: "adjustment",
      entityId: created.id,
      before: { feeId: plan.feeId, lotId: scope.lotId, capital: plan.capitalBefore, interest: plan.before?.accruedInterest ?? null },
      after: {
        feeId: plan.feeId,
        lotId: scope.lotId,
        capital: plan.capitalAfter,
        interest: plan.after?.accruedInterest ?? null,
        amount: input.amount,
        reason: input.reason,
        ...(input.feeMonthId ? { feeMonthId: input.feeMonthId } : {}),
        ...(input.extraordinaryFeeId ? { extraordinaryFeeId: input.extraordinaryFeeId } : {}),
        paidCapital: plan.before?.paidCapital ?? null,
        paidInterest: plan.before?.paidInterest ?? null,
      },
    });

    if (plan.credit > 0) {
      const lotCredit = { id: crypto.randomUUID() };
      await tx.insert(lotCredits).values({
        id: lotCredit.id,
        ...scope,
        adjustmentId: created.id,
        amount: plan.credit,
        refundedCapital: plan.creditCapital,
        refundedInterest: plan.creditInterest,
        creditedAt: now,
      });
      await tx.insert(paymentAlerts).values({ ...scope, kind: "credit", adjustmentId: created.id, amount: plan.credit });
      await recordAudit(tx, session, {
        projectId: scope.projectId,
        action: "lot_credit.created",
        entityType: "lot_credit",
        entityId: lotCredit.id,
        after: {
          lotId: scope.lotId,
          feeId: plan.feeId,
          adjustmentId: created.id,
          capitalBefore: plan.capitalBefore,
          capitalAfter: plan.capitalAfter,
          paidCapital: plan.before?.paidCapital ?? null,
          paidInterest: plan.before?.paidInterest ?? null,
          interestBefore: plan.before?.accruedInterest ?? null,
          interestAfter: plan.after?.accruedInterest ?? null,
          capitalSurplus: plan.creditCapital,
          interestSurplus: plan.creditInterest,
          amount: plan.credit,
          creditedAt: now.toISOString(),
        },
      });
    }
    return { id: created.id, ...preview(plan) };
  }
}

export type FeeAdjustmentRow = {
  id: string;
  amount: number;
  reason: string;
  createdAt: Date;
  /** Capital de la cuota después de este ajuste. */
  capitalAfter: number;
  /** Saldo a favor que dejó (capital + mora pagados de más); 0 si no dejó. */
  credit: number;
  /** De ese saldo a favor, cuánto es capital pagado de más. */
  creditCapital: number;
};

export type FeeDetail = {
  id: string;
  lotId: string;
  blockNumber: string;
  lotNumber: string;
  period: string;
  kind: FeeKind;
  /** Valor con que se generó la cuota. */
  originalAmount: number;
  assemblyReference: string | null;
  /** Motivo (solo multas). */
  reason: string | null;
  /** Nota vigente de la extraordinaria (texto plano); null en las demás. */
  note: string | null;
  createdAt: Date;
  /** Valor más ajustes. */
  capital: number;
  paidCapital: number;
  paidInterest: number;
  /** Lo que se debe hoy; null si falta un parámetro de mora para calcularlo. */
  owed: { capital: number; interest: number } | null;
  adjustments: FeeAdjustmentRow[];
};

/** Detalle de una cuota del proyecto de la sesión, con su historial de ajustes. Todos los roles lo ven. */
export async function getFeeDetail(
  db: Db,
  session: ProjectSession,
  feeId: string,
  today: string = todayInBogota(),
): Promise<FeeDetail | null> {
  const [fee] = await db
    .select({
      id: fees.id,
      lotId: fees.lotId,
      blockNumber: lots.blockNumber,
      lotNumber: lots.lotNumber,
      period: fees.period,
      kind: fees.kind,
      originalAmount: fees.amount,
      assemblyReference: fees.assemblyReference,
      reason: fees.reason,
      note: extraordinaryFees.note,
      createdAt: fees.createdAt,
    })
    .from(fees)
    .innerJoin(lots, and(eq(lots.projectId, fees.projectId), eq(lots.id, fees.lotId)))
    .leftJoin(
      extraordinaryFees,
      and(eq(extraordinaryFees.projectId, fees.projectId), eq(extraordinaryFees.id, fees.extraordinaryFeeId)),
    )
    .where(and(eq(fees.projectId, session.projectId), eq(fees.id, feeId)));
  if (!fee) return null;

  const scope = { projectId: session.projectId, lotId: fee.lotId };
  const [rows, ledger] = await Promise.all([
    db
      .select({
        id: adjustments.id,
        amount: adjustments.amount,
        reason: adjustments.reason,
        createdAt: adjustments.createdAt,
        credit: sql`coalesce(${lotCredits.amount}, 0)`.mapWith(toSafeInteger),
        creditCapital: sql`coalesce(${lotCredits.refundedCapital}, 0)`.mapWith(toSafeInteger),
      })
      .from(adjustments)
      .leftJoin(
        lotCredits,
        and(eq(lotCredits.projectId, adjustments.projectId), eq(lotCredits.adjustmentId, adjustments.id)),
      )
      .where(
        and(eq(adjustments.projectId, session.projectId), eq(adjustments.feeId, feeId), eq(adjustments.kind, "manual")),
      )
      .orderBy(asc(adjustments.createdAt), asc(adjustments.id)),
    loadLotLedger(db, scope),
  ]);
  const entry = ledger.find((f) => f.id === feeId);
  const payments = entry?.payments ?? [];

  let owed: FeeDetail["owed"];
  try {
    const balance = await computeLotBalance(db, scope, today);
    const line = balance.fees.find((f) => f.feeId === feeId);
    owed = { capital: line?.capital ?? 0, interest: line?.interest ?? 0 };
  } catch (error) {
    if (!(error instanceof BalanceUnavailableError)) throw error;
    owed = null;
  }

  let running = fee.originalAmount;
  return {
    ...fee,
    capital: fee.originalAmount + (entry?.adjustments ?? 0),
    paidCapital: sum(payments, "capital"),
    paidInterest: sum(payments, "interest"),
    owed,
    adjustments: rows.map((r) => {
      running += r.amount;
      return { ...r, capitalAfter: running };
    }),
  };
}
