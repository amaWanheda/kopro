/**
 * Meses para generar cuotas ordinarias. Un mes es `YYYY-MM`; los ocupados
 * pueden venir también como primer día (`YYYY-MM-01`, como en `fee_months`).
 * Funciones puras: el servidor sigue validando cada mes al generar.
 */

const toIndex = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
const fromIndex = (index: number) =>
  `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;

const occupiedSet = (occupied: readonly string[]) => new Set(occupied.map((m) => m.slice(0, 7)));

/** `horizon` meses desde `from` (incluido) que no tienen cuota ordinaria. */
export function availableMonths(occupied: readonly string[], from: string, horizon: number): string[] {
  const taken = occupiedSet(occupied);
  const start = toIndex(from);
  const result: string[] = [];
  for (let i = 0; i < horizon; i++) {
    const month = fromIndex(start + i);
    if (!taken.has(month)) result.push(month);
  }
  return result;
}

/**
 * Opciones de «Hasta»: desde `start` (incluido), como máximo `limit` meses,
 * hasta el mes anterior al siguiente mes ocupado. Así el rango nunca incluye un
 * mes con cuota.
 */
export function monthsUntilOccupied(occupied: readonly string[], start: string, limit: number): string[] {
  const taken = occupiedSet(occupied);
  const first = toIndex(start);
  const result: string[] = [];
  for (let i = 0; i < limit; i++) {
    const month = fromIndex(first + i);
    if (taken.has(month)) break;
    result.push(month);
  }
  return result;
}

/** Meses de `from` a `to` (ambos incluidos), como `2027-01`. */
export function monthRange(from: string, to: string): string[] {
  const result: string[] = [];
  for (let i = toIndex(from); i <= toIndex(to); i++) result.push(fromIndex(i));
  return result;
}

/**
 * Opciones de «Desde» y «Hasta» según el tipo. Una sola ordinaria por mes: en
 * la ordinaria no se ofrecen los meses ocupados. La extraordinaria puede ir en
 * cualquier mes, así que ofrece todos desde el mes en curso.
 */
export function generationMonthOptions(input: {
  kind: "ordinary" | "extraordinary";
  occupied: readonly string[];
  currentMonth: string;
  from: string;
  horizon: number;
  maxMonths: number;
}): { fromOptions: string[]; toOptions: string[] } {
  const occupied = input.kind === "ordinary" ? input.occupied : [];
  return {
    fromOptions: availableMonths(occupied, input.currentMonth, input.horizon),
    toOptions: input.from ? monthsUntilOccupied(occupied, input.from, input.maxMonths) : [],
  };
}
