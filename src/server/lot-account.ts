import "server-only";

import { and, asc, desc, eq, sql } from "drizzle-orm";

import type { AdjustmentKind } from "@/config/adjustments";
import type { FeeKind } from "@/config/fees";
import type { LotStatus } from "@/config/lots";
import { STAFF_ROLES } from "@/config/roles";
import { adjustments, fees, lotCredits, lots } from "@/db/schema";
import { todayInBogota } from "@/lib/dates";

import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { toSafeInteger } from "./db-values";
import { listLotCredits, type LotCreditDetail } from "./lot-credits";
import type { FeeBalance } from "./payments/balance";
import { isFeeVisible } from "./payments/fee-visibility";
import {
  BalanceUnavailableError,
  computeLotBalance,
  type LotBalance,
  type ResidentBalance,
  toResidentBalance,
} from "./payments/lot-fees";
import { lotPaymentsWithAllocations, type LotPayment } from "./payments/records";
import { assertRole } from "./session";

export type LotAdjustment = {
  id: string;
  kind: AdjustmentKind;
  amount: number;
  reason: string;
  createdAt: Date;
  /** Cuota que corrige (ajuste manual). */
  fee: { id: string; period: string; kind: FeeKind } | null;
  /** Referencia del pago que revierte (anulación). */
  paymentReference: string | null;
  /** Saldo a favor que dejó el ajuste (capital + mora pagados de más); 0 si no dejó. */
  credit: number;
  /** De ese saldo a favor, cuánto es capital pagado de más. */
  creditCapital: number;
};

export type LotAccount = {
  lot: { id: string; blockNumber: string; lotNumber: string; status: LotStatus };
  asOf: string;
  /**
   * Saldo calculado con el mismo cálculo que ve el residente (`computeLotBalance`):
   * `due` es lo que se debe hoy, exactamente lo que ve y paga el residente
   * (`toResidentBalance`), y `upcoming`, las cuotas ya generadas que aún no se
   * cobran (no suman). Si falta un parámetro de mora, `missingParameter` dice
   * cuál, para la administración.
   */
  balance: { ok: true; data: LotBalance & { due: ResidentBalance; upcoming: FeeBalance[] } } | { ok: false; missingParameter: string };
  /** Saldos a favor con su origen, lo disponible y sus decisiones. */
  credits: LotCreditDetail[];
  adjustments: LotAdjustment[];
  payments: LotPayment[];
};

/**
 * Estado de cuenta de un lote para el panel: lo que se debe hoy, las próximas
 * cuotas, saldos a favor, ajustes y pagos con su imputación. Lectura para todos los roles del panel, solo en el
 * proyecto de la sesión. Null si el lote no es de ese proyecto.
 */
export async function getLotAccount(
  db: Db,
  session: ProjectSession,
  lotId: string,
  asOf: string = todayInBogota(),
): Promise<LotAccount | null> {
  assertRole(session, STAFF_ROLES);
  if (!/^[0-9a-f-]{36}$/i.test(lotId)) return null;
  const scope = { projectId: session.projectId, lotId };
  const [lot] = await db
    .select({ id: lots.id, blockNumber: lots.blockNumber, lotNumber: lots.lotNumber, status: lots.status })
    .from(lots)
    .where(and(eq(lots.projectId, scope.projectId), eq(lots.id, lotId)));
  if (!lot) return null;

  const [balance, adjustmentRows, payments, credits] = await Promise.all([
    computeLotBalance(db, scope, asOf).then(
      (data) => ({
        ok: true as const,
        data: {
          ...data,
          due: toResidentBalance(data),
          upcoming: data.fees.filter((f) => !isFeeVisible(f.dueDate, asOf, data.visibilityDays)),
        },
      }),
      (error: unknown) => {
        if (error instanceof BalanceUnavailableError) return { ok: false as const, missingParameter: error.reason };
        throw error;
      },
    ),
    loadAdjustmentRows(db, scope),
    lotPaymentsWithAllocations(db, scope.projectId, lotId),
    listLotCredits(db, scope),
  ]);

  return {
    lot,
    asOf,
    balance,
    payments,
    credits,
    adjustments: toLotAdjustments(adjustmentRows, payments),
  };
}

type Scope = { projectId: string; lotId: string };

/** Ajustes del lote, del más reciente al más antiguo, con la cuota que corrigen y el saldo a favor que dejaron. */
function loadAdjustmentRows(db: Db, scope: Scope) {
  return (
    db
      .select({
        id: adjustments.id,
        kind: adjustments.kind,
        amount: adjustments.amount,
        reason: adjustments.reason,
        createdAt: adjustments.createdAt,
        feeId: fees.id,
        feePeriod: fees.period,
        feeKind: fees.kind,
        paymentId: adjustments.paymentId,
        credit: sql`coalesce(${lotCredits.amount}, 0)`.mapWith(toSafeInteger),
        creditCapital: sql`coalesce(${lotCredits.refundedCapital}, 0)`.mapWith(toSafeInteger),
      })
      .from(adjustments)
      .leftJoin(fees, and(eq(fees.projectId, adjustments.projectId), eq(fees.id, adjustments.feeId)))
      .leftJoin(
        lotCredits,
        and(eq(lotCredits.projectId, adjustments.projectId), eq(lotCredits.adjustmentId, adjustments.id)),
      )
      .where(and(eq(adjustments.projectId, scope.projectId), eq(adjustments.lotId, scope.lotId)))
      .orderBy(desc(adjustments.createdAt), asc(adjustments.id))
  );
}

function toLotAdjustments(
  rows: Awaited<ReturnType<typeof loadAdjustmentRows>>,
  payments: readonly Pick<LotPayment, "paymentId" | "reference">[],
): LotAdjustment[] {
  return rows.map((a) => ({
    id: a.id,
    kind: a.kind,
    amount: a.amount,
    reason: a.reason,
    createdAt: a.createdAt,
    fee: a.feeId && a.feePeriod && a.feeKind ? { id: a.feeId, period: a.feePeriod, kind: a.feeKind } : null,
    paymentReference: a.paymentId ? (payments.find((p) => p.paymentId === a.paymentId)?.reference ?? null) : null,
    credit: a.credit,
    creditCapital: a.creditCapital,
  }));
}

/**
 * Ajustes del lote con la referencia del pago que revierten. Sin control de
 * acceso: quien la llame debe haber verificado la sesión y que el lote sea de su proyecto.
 */
export async function loadLotAdjustments(
  db: Db,
  scope: Scope,
  payments: readonly Pick<LotPayment, "paymentId" | "reference">[],
): Promise<LotAdjustment[]> {
  return toLotAdjustments(await loadAdjustmentRows(db, scope), payments);
}
