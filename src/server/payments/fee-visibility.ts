/**
 * Qué cuotas ve y paga el residente. Funciones puras: el panel de la
 * administración y la mora no las usan (siguen viendo todas las cuotas).
 *
 * Una cuota es visible si su vencimiento es hoy o anterior, o cae dentro de
 * los próximos `windowDays` días (parámetro del proyecto, `fee_visibility_days`).
 * Las fechas son días de Bogotá en formato `AAAA-MM-DD`.
 */

import { UserError } from "../errors";

import type { AllocationItem } from "./allocation";
import { balanceTotal, type FeeBalance } from "./balance";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function dayNumber(day: string): number {
  const ms = DAY_RE.test(day) ? Date.parse(`${day}T00:00:00Z`) : Number.NaN;
  if (Number.isNaN(ms)) throw new RangeError(`Fecha inválida: ${day}`);
  return ms / 86_400_000;
}

/** true si la cuota que vence `dueDate` se muestra y se cobra el día `today`. */
export function isFeeVisible(dueDate: string, today: string, windowDays: number): boolean {
  if (!Number.isSafeInteger(windowDays) || windowDays < 0) {
    throw new RangeError(`Ventana de visibilidad inválida: ${windowDays}`);
  }
  return dayNumber(dueDate) - dayNumber(today) <= windowDays;
}

/** La siguiente cuota que se puede pagar por adelantado: su capital pendiente, sin mora. */
export type AdvanceFee = Pick<FeeBalance, "feeId" | "period" | "kind" | "dueDate" | "note"> & { amount: number };

export type ResidentView = {
  /** Cuotas visibles con saldo, en el orden de imputación. */
  fees: FeeBalance[];
  capital: number;
  interest: number;
  total: number;
  /** Solo sin cuotas visibles pendientes: la más antigua de las demás. */
  advance: AdvanceFee | null;
};

/**
 * Parte el saldo del lote (cuotas con algo por pagar, en el orden de
 * imputación) en lo que el residente ve y paga hoy y, si no debe nada visible,
 * la siguiente cuota ya generada que puede adelantar.
 */
export function residentView(fees: readonly FeeBalance[], today: string, windowDays: number): ResidentView {
  const visible = fees.filter((f) => isFeeVisible(f.dueDate, today, windowDays));
  const next = visible.length === 0 ? fees.find((f) => f.capital > 0) : undefined;
  return {
    fees: visible,
    ...balanceTotal(visible),
    advance: next
      ? {
          feeId: next.feeId,
          period: next.period,
          kind: next.kind,
          dueDate: next.dueDate,
          amount: next.capital,
          ...(next.note ? { note: next.note } : {}),
        }
      : null,
  };
}

/**
 * Importe e imputación de un pago por adelantado. Solo se acepta la cuota que
 * calcula el servidor (la siguiente en orden): nunca se salta un mes.
 */
export function advanceCharge(
  view: Pick<ResidentView, "total" | "advance">,
  feeId: string,
): { amount: number; items: AllocationItem[] } {
  if (view.total > 0) throw new UserError("Primero paga tus cuotas pendientes.");
  const next = view.advance;
  if (!next) throw new UserError("No hay cuotas para pagar por adelantado.");
  if (next.feeId !== feeId) throw new UserError("Solo puedes adelantar la siguiente cuota, en orden.");
  return {
    amount: next.amount,
    items: [{ feeId: next.feeId, period: next.period, kind: next.kind, capital: next.amount, interest: 0 }],
  };
}
