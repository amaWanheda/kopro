/**
 * Saldo de un lote por cuota (capital y mora) a una fecha. Función pura sobre
 * los datos de la base: el cálculo de la mora está en `late-interest.ts` y el
 * orden de imputación en `allocation.ts`.
 */

import { allocatePayment, type AllocationItem, compareForAllocation } from "./allocation";
import { feeDates, type FeeKind, lateInterest, type LateInterestTerms } from "./late-interest";

/** Mensaje para el residente cuando falta el IBC de un mes o la tasa del proyecto. */
export const BALANCE_UNAVAILABLE =
  "No podemos calcular tu saldo con intereses en este momento. La administración debe completar la información de mora; intenta más tarde.";

/** Un pago (real o con saldo a favor) imputado a una cuota. */
type FeePayment = { date: string; interest: number; capital: number };

/** Una cuota con todo lo que la afecta, tal como sale de la base. */
export type FeeLedger = {
  id: string;
  period: string;
  kind: FeeKind;
  /** Valor de la cuota en pesos. */
  amount: number;
  /** Suma de los ajustes que corrigen esta cuota: cambian su capital desde el origen. */
  adjustments: number;
  /** Imputación real de los pagos registrados a esta cuota. */
  payments: readonly FeePayment[];
  /**
   * Día (Bogotá) en que se creó la cuota. Un saldo a favor se le aplica desde
   * ese día, no antes. Sin él, desde la fecha del saldo a favor.
   */
  createdDay?: string;
  /** Motivo de la multa, para mostrarlo al residente. */
  reason?: string | null;
  /** Día de la asignación del lote, si la cuota se creó al asignarlo (ver `lateInterest`). */
  assignedOn?: string | null;
};

/**
 * Saldo a favor de un lote, disponible desde `date`: excedente de un pago, o lo
 * pagado de más de una cuota tras un ajuste negativo (`refund`: capital y mora
 * de la cuota `feeId` que devuelve, suman `amount`). En ese caso es una
 * devolución: cuenta como capital y mora pagados de menos en esa cuota desde
 * `date`, así la cuota queda en 0 sin contarse dos veces, y el saldo se imputa
 * a las demás con la regla global.
 */
export type LotCredit = {
  date: string;
  amount: number;
  refund?: { feeId: string; capital: number; interest: number };
};

export type FeeBalance = AllocationItem & {
  dueDate: string;
  graceUntil: string;
  /** Lo que el saldo a favor ya cubrió de esta cuota (mora + capital). */
  creditApplied: number;
  /** Motivo, solo en las multas. */
  reason?: string;
};

export type LotStatement = {
  /** Cuotas que deben algo a `asOf`, en el orden de imputación. */
  fees: FeeBalance[];
  /** Saldo a favor que queda sin aplicar. */
  credit: number;
  /**
   * Cuotas cuya mora ya pagada supera la causada a `asOf`, sin contar lo ya
   * devuelto como saldo a favor. Pasa tras un ajuste negativo: con el capital
   * menor desde el origen, la mora recalculada baja. `recordManualAdjustment`
   * convierte ese sobrante en saldo a favor del lote, y desde entonces la cuota
   * ya no aparece aquí.
   */
  overpaidInterest: { feeId: string; amount: number; paidInterest: number; accruedInterest: number }[];
  /**
   * Cuotas cuyo capital ya pagado supera su capital (valor + ajustes), sin contar
   * lo ya devuelto como saldo a favor. Pasa tras un ajuste negativo por debajo de
   * lo pagado; `recordManualAdjustment` lo convierte en saldo a favor del lote.
   */
  overpaidCapital: { feeId: string; amount: number; paidCapital: number; capital: number }[];
  /**
   * Por cuota, a `asOf`: capital (valor + ajustes), capital y mora pagados (pagos
   * y saldo a favor, menos lo devuelto) y mora causada. Para auditar ajustes.
   */
  feeTotals: { feeId: string; capital: number; paidCapital: number; accruedInterest: number; paidInterest: number }[];
};

const sum = (items: readonly FeePayment[], key: "interest" | "capital") =>
  items.reduce((total, p) => total + p[key], 0);

function accruedInterest(fee: FeeLedger, base: number, paid: readonly FeePayment[], asOf: string, terms: LateInterestTerms) {
  return lateInterest(
    {
      period: fee.period,
      kind: fee.kind,
      capital: Math.max(0, base),
      capitalPayments: paid.filter((p) => p.capital > 0).map((p) => ({ date: p.date, amount: p.capital })),
      assignedOn: fee.assignedOn ?? null,
    },
    asOf,
    terms,
  );
}

/** Capital y mora que se deben de una cuota el día `day`, con lo pagado hasta ese día. */
function owedAt(fee: FeeLedger, base: number, paid: readonly FeePayment[], day: string, terms: LateInterestTerms) {
  const prior = paid.filter((p) => p.date <= day);
  return {
    capital: Math.max(0, base - sum(prior, "capital")),
    interest: Math.max(0, accruedInterest(fee, base, prior, day, terms) - sum(prior, "interest")),
  };
}

/**
 * Lo que se debe de cada cuota a `asOf` y el saldo a favor que queda.
 *
 * Por cuota: capital (valor + ajustes − capital pagado) y mora (causada − mora
 * pagada). El saldo a favor (CLAUDE.md, "Reglas de dinero") se aplica solo, como
 * un pago hecho el día en que existe: cada día en que llega un saldo a favor o
 * se crea una cuota, el saldo disponible se imputa con la regla global de
 * `allocatePayment` (primero toda la mora de las cuotas que ya existen, de la
 * más antigua a la más nueva; luego el capital en el mismo orden). Se usa del
 * saldo a favor más antiguo. No se guarda esa aplicación: se deriva siempre
 * igual de datos inmutables (cuotas, pagos y saldos a favor).
 */
export function lotStatement(
  fees: readonly FeeLedger[],
  asOf: string,
  terms: LateInterestTerms,
  credits: readonly LotCredit[] = [],
): LotStatement {
  for (const c of credits) {
    if (!Number.isSafeInteger(c.amount) || c.amount <= 0) throw new RangeError(`Saldo a favor inválido: ${c.amount}`);
    if (c.refund) {
      const { capital, interest } = c.refund;
      if (!Number.isSafeInteger(capital) || !Number.isSafeInteger(interest) || capital < 0 || interest < 0 || capital + interest !== c.amount) {
        throw new RangeError(`Desglose de saldo a favor inválido: ${capital} + ${interest} ≠ ${c.amount}`);
      }
    }
  }
  const pool = credits
    .filter((c) => c.date <= asOf)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((c) => ({ date: c.date, left: c.amount }));

  // Lo devuelto como saldo a favor tras un ajuste: capital y mora pagados de menos en su
  // cuota desde ese día. Así la cuota no queda negativa ni vuelve a recibir ese saldo, y lo
  // pagado de más no se cuenta dos veces. Los pagos (`payments`) no se tocan.
  const refunds = (feeId: string): FeePayment[] =>
    credits.flatMap((c) =>
      c.refund?.feeId === feeId && c.date <= asOf
        ? [{ date: c.date, interest: -c.refund.interest, capital: -c.refund.capital }]
        : [],
    );

  const ordered = [...fees]
    .sort((a, b) => compareForAllocation({ ...a, feeId: a.id }, { ...b, feeId: b.id }))
    .map((fee) => {
      const base = fee.amount + fee.adjustments;
      if (!Number.isSafeInteger(base)) throw new RangeError(`Capital inválido en la cuota ${fee.id}`);
      return { fee, base, fromCredit: [] as FeePayment[], refunded: refunds(fee.id) };
    });

  // Días en que puede aplicarse saldo a favor: cuando llega y cuando aparece una cuota.
  const firstCredit = pool[0]?.date;
  const days = firstCredit
    ? [
        ...new Set([
          ...pool.map((c) => c.date),
          ...fees.flatMap((f) => (f.createdDay && f.createdDay > firstCredit && f.createdDay <= asOf ? [f.createdDay] : [])),
        ]),
      ].sort()
    : [];

  for (const day of days) {
    const available = pool.filter((c) => c.date <= day).reduce((total, c) => total + c.left, 0);
    if (available === 0) continue;
    const eligible = ordered.filter(({ fee }) => !fee.createdDay || fee.createdDay <= day);
    const items = eligible.map(({ fee, base, fromCredit, refunded }): AllocationItem => ({
      feeId: fee.id,
      period: fee.period,
      kind: fee.kind,
      ...owedAt(fee, base, [...fee.payments, ...fromCredit, ...refunded], day, terms),
    }));
    const allocation = allocatePayment(available, items);
    for (const line of allocation.lines) {
      const entry = eligible.find(({ fee }) => fee.id === line.feeId);
      if (entry && line.interestPaid + line.capitalPaid > 0) {
        entry.fromCredit.push({ date: day, interest: line.interestPaid, capital: line.capitalPaid });
      }
    }
    let toConsume = allocation.applied;
    for (const c of pool) {
      if (toConsume === 0 || c.date > day) break;
      const used = Math.min(c.left, toConsume);
      c.left -= used;
      toConsume -= used;
    }
  }

  const overpaidInterest: LotStatement["overpaidInterest"] = [];
  const overpaidCapital: LotStatement["overpaidCapital"] = [];
  const feeTotals: LotStatement["feeTotals"] = [];
  const balances = ordered.map(({ fee, base, fromCredit, refunded }): FeeBalance => {
    const paid = [...fee.payments, ...fromCredit, ...refunded];
    const accrued = accruedInterest(fee, base, paid, asOf, terms);
    const paidInterest = sum(paid, "interest");
    const interest = accrued - paidInterest;
    if (interest < 0) overpaidInterest.push({ feeId: fee.id, amount: -interest, paidInterest, accruedInterest: accrued });
    const paidCapital = sum(paid, "capital");
    if (paidCapital > base) overpaidCapital.push({ feeId: fee.id, amount: paidCapital - base, paidCapital, capital: base });
    feeTotals.push({ feeId: fee.id, capital: base, paidCapital, accruedInterest: accrued, paidInterest });
    return {
      feeId: fee.id,
      period: fee.period,
      kind: fee.kind,
      capital: Math.max(0, base - paidCapital),
      interest: Math.max(0, interest),
      creditApplied: sum(fromCredit, "interest") + sum(fromCredit, "capital"),
      ...feeDates(fee.period, terms),
      ...(fee.reason ? { reason: fee.reason } : {}),
    };
  });

  return {
    fees: balances.filter((fee) => fee.capital + fee.interest > 0),
    credit: pool.reduce((total, c) => total + c.left, 0),
    overpaidInterest,
    overpaidCapital,
    feeTotals,
  };
}

/** Lo que se debe de cada cuota a `asOf`, sin saldos a favor. */
export function lotBalance(fees: readonly FeeLedger[], asOf: string, terms: LateInterestTerms): FeeBalance[] {
  return lotStatement(fees, asOf, terms).fees;
}

export function balanceTotal(balance: readonly Pick<FeeBalance, "capital" | "interest">[]) {
  const capital = balance.reduce((sum, f) => sum + f.capital, 0);
  const interest = balance.reduce((sum, f) => sum + f.interest, 0);
  return { capital, interest, total: capital + interest };
}
