/**
 * Imputación de un abono (CLAUDE.md, sección "Mora"). Función pura.
 *
 * Imputación global: primero toda la mora de todas las cuotas, de la más
 * antigua a la más nueva; solo el excedente va a capital, también de la más
 * antigua a la más nueva. Lo que sobre queda como no imputado: esta función no
 * decide qué hacer con un saldo a favor.
 */

import type { FeeKind } from "./late-interest";

export type AllocationItem = {
  feeId: string;
  /** Primer día del mes: `2026-12-01`. */
  period: string;
  kind: FeeKind;
  /** Lo que se debe hoy de cada parte, en pesos enteros. */
  interest: number;
  capital: number;
};

export type AllocationLine = {
  feeId: string;
  period: string;
  kind: FeeKind;
  interestPaid: number;
  capitalPaid: number;
  interestRemaining: number;
  capitalRemaining: number;
};

export type Allocation = {
  /** Una línea por cuota, en el orden de imputación (también las que no recibieron nada). */
  lines: AllocationLine[];
  applied: number;
  /** Lo que sobró después de cubrir todas las cuotas. */
  unapplied: number;
};

const KIND_ORDER: Record<FeeKind, number> = { ordinary: 0, extraordinary: 1, fine: 2 };

/**
 * Orden de imputación: periodo más antiguo primero. En el mismo periodo, la
 * ordinaria, luego la extraordinaria y al final las multas; y por id para que
 * sea estable.
 */
export function compareForAllocation(
  a: Pick<AllocationItem, "period" | "kind" | "feeId">,
  b: Pick<AllocationItem, "period" | "kind" | "feeId">,
): number {
  return (
    a.period.localeCompare(b.period) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.feeId.localeCompare(b.feeId)
  );
}

function assertPesos(value: number, label: string, { positive }: { positive: boolean }): void {
  if (!Number.isSafeInteger(value) || value < 0 || (positive && value === 0)) {
    throw new RangeError(`${label} debe ser un entero de pesos${positive ? " positivo" : " no negativo"}: ${value}`);
  }
}

export function allocatePayment(amount: number, items: readonly AllocationItem[]): Allocation {
  assertPesos(amount, "El abono", { positive: true });
  const ids = new Set<string>();
  for (const item of items) {
    assertPesos(item.interest, "La mora", { positive: false });
    assertPesos(item.capital, "El capital", { positive: false });
    if (ids.has(item.feeId)) throw new RangeError(`Cuota repetida: ${item.feeId}`);
    ids.add(item.feeId);
  }

  const sorted = [...items].sort(compareForAllocation);
  let left = amount;
  // Primera pasada: la mora de todas las cuotas.
  const interestPaid = sorted.map((item) => {
    const paid = Math.min(left, item.interest);
    left -= paid;
    return paid;
  });
  // Segunda pasada: con lo que sobre, el capital.
  const capitalPaid = sorted.map((item) => {
    const paid = Math.min(left, item.capital);
    left -= paid;
    return paid;
  });
  const lines = sorted.map((item, i): AllocationLine => {
    const interest = interestPaid[i] ?? 0;
    const capital = capitalPaid[i] ?? 0;
    return {
      feeId: item.feeId,
      period: item.period,
      kind: item.kind,
      interestPaid: interest,
      capitalPaid: capital,
      interestRemaining: item.interest - interest,
      capitalRemaining: item.capital - capital,
    };
  });
  return { lines, applied: amount - left, unapplied: left };
}
