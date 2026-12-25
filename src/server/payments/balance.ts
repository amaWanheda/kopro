/**
 * Saldo de un lote por cuota (capital y mora) a una fecha. Función pura sobre
 * los datos de la base: el cálculo de la mora está en `late-interest.ts` y el
 * orden de imputación en `allocation.ts`.
 */

import { type AllocationItem, compareForAllocation } from "./allocation";
import { feeDates, type FeeKind, lateInterest, type LateInterestTerms } from "./late-interest";

/** Mensaje para el residente cuando falta el IBC de un mes. */
export const BALANCE_UNAVAILABLE =
  "No podemos calcular tu saldo con intereses en este momento. La administración debe completar la información de mora; intenta más tarde.";

/**
 * Un pago imputado a una cuota: de un pago real o de una aplicación de saldo a
 * favor que decidió la administración (`creditId`, el saldo del que sale).
 */
export type FeePayment = { date: string; interest: number; capital: number; creditId?: string };

/** Una cuota con todo lo que la afecta, tal como sale de la base. */
export type FeeLedger = {
  id: string;
  period: string;
  kind: FeeKind;
  /** Valor de la cuota en pesos. */
  amount: number;
  /** Suma de los ajustes que corrigen esta cuota: cambian su capital desde el origen. */
  adjustments: number;
  /** Imputación real de los pagos y de las aplicaciones vigentes de saldo a favor a esta cuota. */
  payments: readonly FeePayment[];
  /** Motivo de la multa, para mostrarlo al residente. */
  reason?: string | null;
  /** Nota de la extraordinaria, para mostrarla al residente y a la administración. */
  note?: string | null;
  /** Día de la asignación del lote, si la cuota se creó al asignarlo (ver `lateInterest`). */
  assignedOn?: string | null;
};

/**
 * Saldo a favor de un lote, desde `date`: excedente de un pago, o lo pagado de
 * más de una cuota tras un ajuste negativo (`refund`: capital y mora de la cuota
 * `feeId` que devuelve, suman `amount`). En ese caso cuenta como capital y mora
 * pagados de menos en esa cuota desde `date`, así la cuota queda en 0 sin
 * contarse dos veces.
 *
 * Nunca se aplica solo (CLAUDE.md, "Reglas de dinero"): lo que la
 * administración aplica llega como pagos de las cuotas con su `creditId`, y lo
 * que devuelve, en `paidOut`. Lo demás sigue disponible.
 */
export type LotCredit = {
  id: string;
  date: string;
  amount: number;
  refund?: { feeId: string; capital: number; interest: number };
  /** Devoluciones vigentes (registradas y no anuladas), con su fecha. */
  paidOut?: readonly { date: string; amount: number }[];
};

/** Uso de un saldo a favor a `asOf`. */
export type CreditBalance = {
  creditId: string;
  date: string;
  amount: number;
  /** Aplicado a cuotas. */
  applied: number;
  /** Devuelto al residente. */
  paidOut: number;
  /** Lo que queda por decidir. */
  available: number;
};

export type FeeBalance = AllocationItem & {
  dueDate: string;
  graceUntil: string;
  /** Lo que las aplicaciones de saldo a favor ya cubrieron de esta cuota (mora + capital). */
  creditApplied: number;
  /** Motivo, solo en las multas. */
  reason?: string;
  /** Nota, solo en las extraordinarias (texto plano). */
  note?: string;
};

export type LotStatement = {
  /** Cuotas que deben algo a `asOf`, en el orden de imputación. */
  fees: FeeBalance[];
  /** Saldo a favor disponible (sin decidir) a `asOf`, sumando todos los saldos. */
  credit: number;
  /** Cada saldo a favor existente a `asOf`, del más antiguo al más nuevo. */
  credits: CreditBalance[];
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
   * y aplicaciones de saldo a favor, menos lo devuelto) y mora causada. Para auditar ajustes.
   */
  feeTotals: { feeId: string; capital: number; paidCapital: number; accruedInterest: number; paidInterest: number }[];
};

const sum = (items: readonly FeePayment[], key: "interest" | "capital") =>
  items.reduce((total, p) => total + p[key], 0);

const isPesos = (n: number, min: number) => Number.isSafeInteger(n) && n >= min;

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

function validateCredits(fees: readonly FeeLedger[], credits: readonly LotCredit[]) {
  for (const c of credits) {
    if (!isPesos(c.amount, 1)) throw new RangeError(`Saldo a favor inválido: ${c.amount}`);
    if (c.refund) {
      const { capital, interest } = c.refund;
      if (!isPesos(capital, 0) || !isPesos(interest, 0) || capital + interest !== c.amount) {
        throw new RangeError(`Desglose de saldo a favor inválido: ${capital} + ${interest} ≠ ${c.amount}`);
      }
    }
    for (const out of c.paidOut ?? []) {
      if (!isPesos(out.amount, 1)) throw new RangeError(`Devolución de saldo a favor inválida: ${out.amount}`);
    }
  }
  const ids = new Set(credits.map((c) => c.id));
  for (const fee of fees) {
    for (const p of fee.payments) {
      if (p.creditId !== undefined && !ids.has(p.creditId)) {
        throw new RangeError(`La cuota ${fee.id} tiene una aplicación de un saldo a favor que no existe.`);
      }
    }
  }
}

/**
 * Lo que se debe de cada cuota a `asOf` y lo que queda de cada saldo a favor.
 *
 * Por cuota: capital (valor + ajustes − capital pagado) y mora (causada − mora
 * pagada). Lo pagado incluye las aplicaciones vigentes de saldo a favor, desde
 * el día en que se aplicaron. El saldo a favor no se reparte aquí: queda
 * disponible hasta que la administración lo aplique o lo devuelva
 * (`lot-credits.ts`).
 */
export function lotStatement(
  fees: readonly FeeLedger[],
  asOf: string,
  terms: LateInterestTerms,
  credits: readonly LotCredit[] = [],
): LotStatement {
  validateCredits(fees, credits);

  // Lo devuelto como saldo a favor tras un ajuste: capital y mora pagados de menos en su
  // cuota desde ese día. Así la cuota no queda negativa y lo pagado de más no se cuenta dos
  // veces. Los pagos (`payments`) no se tocan.
  const refunds = (feeId: string): FeePayment[] =>
    credits.flatMap((c) =>
      c.refund?.feeId === feeId && c.date <= asOf
        ? [{ date: c.date, interest: -c.refund.interest, capital: -c.refund.capital }]
        : [],
    );

  const appliedByCredit = new Map<string, number>();
  for (const fee of fees) {
    for (const p of fee.payments) {
      if (p.creditId !== undefined && p.date <= asOf) {
        appliedByCredit.set(p.creditId, (appliedByCredit.get(p.creditId) ?? 0) + p.interest + p.capital);
      }
    }
  }
  const creditBalances = credits
    .filter((c) => c.date <= asOf)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
    .map((c): CreditBalance => {
      const applied = appliedByCredit.get(c.id) ?? 0;
      const paidOut = (c.paidOut ?? []).filter((o) => o.date <= asOf).reduce((total, o) => total + o.amount, 0);
      const available = c.amount - applied - paidOut;
      if (available < 0) throw new RangeError(`El saldo a favor ${c.id} se usó por encima de su valor.`);
      return { creditId: c.id, date: c.date, amount: c.amount, applied, paidOut, available };
    });

  const ordered = [...fees].sort((a, b) => compareForAllocation({ ...a, feeId: a.id }, { ...b, feeId: b.id }));

  const overpaidInterest: LotStatement["overpaidInterest"] = [];
  const overpaidCapital: LotStatement["overpaidCapital"] = [];
  const feeTotals: LotStatement["feeTotals"] = [];
  const balances = ordered.map((fee): FeeBalance => {
    const base = fee.amount + fee.adjustments;
    if (!Number.isSafeInteger(base)) throw new RangeError(`Capital inválido en la cuota ${fee.id}`);
    const paid = [...fee.payments, ...refunds(fee.id)];
    const fromCredit = fee.payments.filter((p) => p.creditId !== undefined && p.date <= asOf);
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
      ...(fee.note ? { note: fee.note } : {}),
    };
  });

  return {
    fees: balances.filter((fee) => fee.capital + fee.interest > 0),
    credit: creditBalances.reduce((total, c) => total + c.available, 0),
    credits: creditBalances,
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
