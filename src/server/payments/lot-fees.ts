import "server-only";

import { and, asc, eq, isNull, notExists, or, sql } from "drizzle-orm";

import {
  adjustments,
  extraordinaryFees,
  fees,
  feeDayCorrections,
  ibcRates,
  lotCreditApplications,
  lotCreditMovements,
  lotCredits,
  paymentAlerts,
  paymentAllocations,
  payments,
  projects,
  rateCorrections,
} from "@/db/schema";
import { toBogotaDay, todayInBogota } from "@/lib/dates";

import type { ResidentSession } from "../auth/resident-session";
import { recordSystemAudit } from "../audit";
import type { Db } from "../auth/types";
import { toSafeInteger } from "../db-values";
import { safeErrorDetail, uniqueViolation, UserError } from "../errors";
import { assertRole } from "../session";
import { inTransaction } from "../transaction";

import {
  BALANCE_UNAVAILABLE,
  balanceTotal,
  type CreditBalance,
  type FeeBalance,
  type FeeLedger,
  type LotCredit,
  type LotStatement,
  lotStatement,
} from "./balance";
import { residentView, type ResidentView } from "./fee-visibility";

export { BALANCE_UNAVAILABLE };
import {
  LateInterestConfigError,
  type LateInterestTerms,
  MissingIbcError,
  type RateCorrection,
} from "./late-interest";

type Scope = { projectId: string; lotId: string };

/**
 * Falta un parámetro de mora (IBC de un mes). El residente
 * ve el mensaje genérico; `reason` es para la administración (sin datos personales).
 */
export class BalanceUnavailableError extends UserError {
  constructor(readonly reason: string) {
    super(BALANCE_UNAVAILABLE);
    this.name = "BalanceUnavailableError";
  }
}

/** El pago no tiene una reversión (anulación de la pasarela): solo esos cuentan en el saldo. */
const notReversed = notExists(
  sql`(select 1 from ${adjustments} where ${adjustments.projectId} = ${payments.projectId}
    and ${adjustments.paymentId} = ${payments.id} and ${adjustments.kind} = 'payment_reversal')`,
);

/** El movimiento de saldo a favor no tiene una anulación registrada. */
export const movementNotCancelled = notExists(
  sql`(select 1 from ${lotCreditMovements} as cancellation
    where cancellation.project_id = ${lotCreditMovements.projectId}
      and cancellation.cancelled_movement_id = ${lotCreditMovements.id})`,
);

/**
 * El saldo a favor de una rebaja con nota crédito (`adjustments.kind = 'credit_note'`)
 * cae con su pago: si la pasarela anula el pago facturado, la rebaja tampoco cuenta.
 */
const rebateNotReversed = notExists(
  sql`(select 1 from ${adjustments} as rebate
    inner join ${adjustments} as reversal on reversal.project_id = rebate.project_id
      and reversal.payment_id = rebate.payment_id and reversal.kind = 'payment_reversal'
    where rebate.project_id = ${lotCredits.projectId} and rebate.id = ${lotCredits.adjustmentId}
      and rebate.kind = 'credit_note')`,
);

/**
 * El saldo a favor sigue vigente: no viene de un pago que la pasarela anuló, ni
 * de la rebaja de uno. Requiere `lot_credits` y un `left join` de `payments` por
 * `lot_credits.payment_id`.
 */
export const creditNotReversed = and(or(isNull(lotCredits.paymentId), notReversed), rebateNotReversed);

const creditPayment = and(eq(payments.projectId, lotCredits.projectId), eq(payments.id, lotCredits.paymentId));

/**
 * Cuotas de un lote con sus ajustes, la imputación REAL de los pagos
 * registrados (`payment_allocations`, nunca intentos) y las aplicaciones
 * vigentes de saldo a favor, como pagos desde el día en que se aplicaron.
 * Siempre filtra por el proyecto. Un pago revertido (anulado por la pasarela)
 * no cuenta: el saldo queda como si no se hubiera hecho, mora incluida; tampoco
 * las aplicaciones del saldo a favor que dejó.
 */
export async function loadLotLedger(db: Db, scope: Scope): Promise<FeeLedger[]> {
  const adjusted = db
    .select({ total: sql`coalesce(sum(${adjustments.amount}), 0)` })
    .from(adjustments)
    .where(and(eq(adjustments.projectId, fees.projectId), eq(adjustments.feeId, fees.id)));

  const [rows, allocations, applications] = await Promise.all([
    db
      .select({
        id: fees.id,
        period: fees.period,
        kind: fees.kind,
        amount: fees.amount,
        reason: fees.reason,
        // Nota vigente de la extraordinaria (se puede corregir): la ven la administración y el residente.
        note: extraordinaryFees.note,
        assignedOn: fees.assignedOn,
        // `sum` de bigint llega como decimal (texto): entero exacto, sin pasar por float.
        adjustments: sql`(${adjusted})`.mapWith(toSafeInteger),
      })
      .from(fees)
      .leftJoin(
        extraordinaryFees,
        and(eq(extraordinaryFees.projectId, fees.projectId), eq(extraordinaryFees.id, fees.extraordinaryFeeId)),
      )
      .where(and(eq(fees.projectId, scope.projectId), eq(fees.lotId, scope.lotId)))
      .orderBy(asc(fees.period)),
    db
      .select({
        feeId: paymentAllocations.feeId,
        interest: paymentAllocations.interest,
        capital: paymentAllocations.capital,
        paidAt: payments.paidAt,
      })
      .from(paymentAllocations)
      .innerJoin(
        payments,
        and(eq(payments.projectId, paymentAllocations.projectId), eq(payments.id, paymentAllocations.paymentId)),
      )
      .where(
        and(eq(paymentAllocations.projectId, scope.projectId), eq(paymentAllocations.lotId, scope.lotId), notReversed),
      ),
    db
      .select({
        feeId: lotCreditApplications.feeId,
        interest: lotCreditApplications.interest,
        capital: lotCreditApplications.capital,
        appliedAt: lotCreditMovements.createdAt,
        creditId: lotCreditMovements.lotCreditId,
      })
      .from(lotCreditApplications)
      .innerJoin(
        lotCreditMovements,
        and(
          eq(lotCreditMovements.projectId, lotCreditApplications.projectId),
          eq(lotCreditMovements.id, lotCreditApplications.movementId),
        ),
      )
      .innerJoin(
        lotCredits,
        and(eq(lotCredits.projectId, lotCreditMovements.projectId), eq(lotCredits.id, lotCreditMovements.lotCreditId)),
      )
      .leftJoin(payments, creditPayment)
      .where(
        and(
          eq(lotCreditApplications.projectId, scope.projectId),
          eq(lotCreditApplications.lotId, scope.lotId),
          movementNotCancelled,
          creditNotReversed,
        ),
      ),
  ]);

  return rows.map((fee) => ({
    ...fee,
    payments: [
      ...allocations
        .filter((a) => a.feeId === fee.id)
        .map((a) => ({ date: toBogotaDay(a.paidAt), interest: a.interest, capital: a.capital })),
      ...applications
        .filter((a) => a.feeId === fee.id)
        .map((a) => ({ date: toBogotaDay(a.appliedAt), interest: a.interest, capital: a.capital, creditId: a.creditId })),
    ],
  }));
}

/**
 * Saldos a favor vigentes del lote, con el día en que quedaron disponibles:
 * excedentes de pagos no revertidos, y capital y mora pagados de más tras un
 * ajuste (con la cuota de origen y el desglose que devuelve). Cada uno con sus
 * devoluciones no anuladas; lo aplicado llega en `loadLotLedger`.
 */
export async function loadLotCredits(db: Db, scope: Scope): Promise<LotCredit[]> {
  const [rows, refunds] = await Promise.all([
    db
      .select({
        id: lotCredits.id,
        amount: lotCredits.amount,
        creditedAt: lotCredits.creditedAt,
        feeId: adjustments.feeId,
        refundedCapital: lotCredits.refundedCapital,
        refundedInterest: lotCredits.refundedInterest,
      })
      .from(lotCredits)
      .leftJoin(payments, creditPayment)
      .leftJoin(
        adjustments,
        and(eq(adjustments.projectId, lotCredits.projectId), eq(adjustments.id, lotCredits.adjustmentId)),
      )
      .where(and(eq(lotCredits.projectId, scope.projectId), eq(lotCredits.lotId, scope.lotId), creditNotReversed))
      .orderBy(asc(lotCredits.creditedAt), asc(lotCredits.id)),
    db
      .select({ creditId: lotCreditMovements.lotCreditId, amount: lotCreditMovements.amount, createdAt: lotCreditMovements.createdAt })
      .from(lotCreditMovements)
      .where(
        and(
          eq(lotCreditMovements.projectId, scope.projectId),
          eq(lotCreditMovements.lotId, scope.lotId),
          eq(lotCreditMovements.kind, "refund"),
          movementNotCancelled,
        ),
      ),
  ]);
  return rows.map((r) => {
    const paidOut = refunds
      .filter((m) => m.creditId === r.id)
      .map((m) => ({ date: toBogotaDay(m.createdAt), amount: m.amount }));
    return {
      id: r.id,
      date: toBogotaDay(r.creditedAt),
      amount: r.amount,
      ...(r.feeId && r.refundedCapital !== null && r.refundedInterest !== null
        ? { refund: { feeId: r.feeId, capital: r.refundedCapital, interest: r.refundedInterest } }
        : {}),
      ...(paidOut.length > 0 ? { paidOut } : {}),
    };
  });
}

/**
 * Días de vencimiento y gracia del proyecto y el IBC de todos los meses registrados (es
 * nacional), con sus correcciones hacia adelante.
 */
export async function loadInterestTerms(
  db: Db,
  projectId: string,
): Promise<LateInterestTerms & { minPartialPayment: number | null; visibilityDays: number }> {
  const [[project], ibc, corrections, dayCorrections] = await Promise.all([
    db
      .select({
        dueDay: projects.feeDueDay,
        graceDay: projects.feeGraceDay,
        minPartialPayment: projects.minPartialPayment,
        visibilityDays: projects.feeVisibilityDays,
      })
      .from(projects)
      .where(eq(projects.id, projectId)),
    db.select({ month: ibcRates.month, ratePct: ibcRates.ratePct }).from(ibcRates),
    db
      .select({
        kind: rateCorrections.kind,
        month: rateCorrections.month,
        ratePct: rateCorrections.ratePct,
        from: rateCorrections.effectiveFrom,
      })
      .from(rateCorrections)
      .where(and(eq(rateCorrections.kind, "ibc"), isNull(rateCorrections.projectId)))
      .orderBy(asc(rateCorrections.effectiveFrom), asc(rateCorrections.recordedAt)),
    db
      .select({ from: feeDayCorrections.effectiveFrom, dueDay: feeDayCorrections.dueDay, graceDay: feeDayCorrections.graceDay })
      .from(feeDayCorrections)
      .where(eq(feeDayCorrections.projectId, projectId))
      .orderBy(asc(feeDayCorrections.effectiveFrom), asc(feeDayCorrections.recordedAt)),
  ]);
  if (!project) throw new Error("El proyecto de la sesión no existe.");
  const ibcCorrections = new Map<string, RateCorrection[]>();
  for (const c of corrections) {
    const item = { from: c.from, ratePct: c.ratePct };
    if (c.month) {
      const key = c.month.slice(0, 7);
      ibcCorrections.set(key, [...(ibcCorrections.get(key) ?? []), item]);
    }
  }
  return {
    dueDay: project.dueDay,
    graceDay: project.graceDay,
    minPartialPayment: project.minPartialPayment,
    visibilityDays: project.visibilityDays,
    ibcByMonth: new Map(ibc.map((r) => [r.month.slice(0, 7), r.ratePct])),
    ibcCorrections,
    feeDayCorrections: dayCorrections,
  };
}

export type LotBalance = {
  asOf: string;
  fees: FeeBalance[];
  capital: number;
  interest: number;
  total: number;
  /** Saldo a favor disponible: el que la administración aún no aplica ni devuelve. */
  credit: number;
  /** Cada saldo a favor vigente con lo aplicado, lo devuelto y lo disponible. */
  credits: CreditBalance[];
  minPartialPayment: number | null;
  /** Días antes del vencimiento en que el residente ve la cuota (parámetro del proyecto). */
  visibilityDays: number;
  /** Por cuota (todas, pagadas o no): capital, capital pagado, mora causada y mora pagada a `asOf`. */
  feeTotals: LotStatement["feeTotals"];
};

/**
 * Saldo del lote de la sesión a `asOf` (hoy en Bogotá): capital y mora por
 * cuota. Si falta el IBC de un mes, falla con un mensaje
 * para el residente: nunca se supone una tasa.
 */
export async function computeLotBalance(db: Db, scope: Scope, asOf: string): Promise<LotBalance> {
  const [ledger, credits, { minPartialPayment, visibilityDays, ...terms }] = await Promise.all([
    loadLotLedger(db, scope),
    loadLotCredits(db, scope),
    loadInterestTerms(db, scope.projectId),
  ]);
  try {
    const statement = lotStatement(ledger, asOf, terms, credits);
    return {
      asOf,
      fees: statement.fees,
      ...balanceTotal(statement.fees),
      credit: statement.credit,
      credits: statement.credits,
      minPartialPayment,
      visibilityDays,
      feeTotals: statement.feeTotals,
    };
  } catch (error) {
    if (error instanceof MissingIbcError || error instanceof LateInterestConfigError) {
      // Sin datos personales: solo qué parámetro falta, para la administración.
      console.error(`[pagos] no se pudo liquidar la mora: ${error.message}`);
      throw new BalanceUnavailableError(error.message);
    }
    throw error;
  }
}

/**
 * Alerta para la administración: un residente no pudo ver su saldo o pagar
 * porque falta un parámetro de mora. Una sola alerta abierta por proyecto y
 * motivo. Va en su propia transacción y nunca hace fallar al llamador.
 */
export async function alertMissingParameter(db: Db, scope: Scope, reason: string): Promise<void> {
  try {
    await inTransaction(db, async (tx) => {
      const alert = { id: crypto.randomUUID() };
      try {
        await tx
          .insert(paymentAlerts)
          .values({ ...alert, ...scope, kind: "missing_parameter", reason, dedupeKey: `${scope.projectId}:${reason}` });
      } catch (error) {
        // Ya hay una abierta con ese motivo: no se repite. Cualquier otro error sí se registra.
        if (uniqueViolation(error) === "payment_alerts_open_dedupe_unique") return;
        throw error;
      }
      await recordSystemAudit(tx, {
        projectId: scope.projectId,
        action: "payment_alert.missing_parameter",
        entityType: "payment_alert",
        entityId: alert.id,
        after: { lotId: scope.lotId, reason },
      });
    });
  } catch (error) {
    console.error(`[pagos] no se pudo crear la alerta de parámetro faltante: ${safeErrorDetail(error)}`);
  }
}

/**
 * Lo que ve y paga el residente: solo las cuotas visibles a `asOf` (ver
 * `fee-visibility.ts`) y, si no debe nada visible, la siguiente cuota que puede
 * adelantar. El saldo a favor (sin decidir: no rebaja nada) y el abono mínimo
 * son los del lote. Es la única definición de lo que se paga hoy: el panel la usa igual.
 */
export type ResidentBalance = ResidentView & Pick<LotBalance, "asOf" | "credit" | "minPartialPayment">;

export function toResidentBalance(balance: LotBalance): ResidentBalance {
  return {
    asOf: balance.asOf,
    credit: balance.credit,
    minPartialPayment: balance.minPartialPayment,
    ...residentView(balance.fees, balance.asOf, balance.visibilityDays),
  };
}

/** Para el portal: saldo visible del lote de la sesión, hoy. */
export async function getResidentBalance(
  db: Db,
  session: ResidentSession,
  asOf: string = todayInBogota(),
): Promise<ResidentBalance> {
  assertRole(session, ["residente"]);
  const scope = { projectId: session.projectId, lotId: session.lotId };
  try {
    return toResidentBalance(await computeLotBalance(db, scope, asOf));
  } catch (error) {
    if (error instanceof BalanceUnavailableError) await alertMissingParameter(db, scope, error.reason);
    throw error;
  }
}
