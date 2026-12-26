import { z } from "zod";

/** Mes `AAAA-MM`. */
const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

/** Periodo del estado de cuenta: mes inicial y final, ambos incluidos (`AAAA-MM`). */
export type StatementPeriod = { from: string; to: string };

/** Meses que muestra el estado de cuenta si la URL no dice otra cosa. */
export const DEFAULT_STATEMENT_MONTHS = 12;

function addMonths(month: string, delta: number): string {
  const [year, m] = month.split("-").map(Number) as [number, number];
  const index = year * 12 + (m - 1) + delta;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** Últimos 12 meses hasta el de `today` (`AAAA-MM-DD`, día de Bogotá). */
export function defaultStatementPeriod(today: string): StatementPeriod {
  const to = today.slice(0, 7);
  return { from: addMonths(to, -(DEFAULT_STATEMENT_MONTHS - 1)), to };
}

/**
 * Filtro de la URL (`from` y `to`, `AAAA-MM`). Un valor inválido o ausente toma
 * el de los últimos 12 meses; si vienen al revés, se ordenan.
 */
export function parseStatementPeriod(input: Record<string, unknown>, today: string): StatementPeriod {
  const fallback = defaultStatementPeriod(today);
  const parsed = z
    .object({
      from: monthSchema.catch(fallback.from),
      to: monthSchema.catch(fallback.to),
    })
    .parse({ from: first(input.from) ?? fallback.from, to: first(input.to) ?? fallback.to });
  return parsed.from <= parsed.to ? parsed : { from: parsed.to, to: parsed.from };
}

/** `?from=a&from=b` llega como lista: vale el primero. */
function first(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value;
}

/** Primer y último día del periodo (`AAAA-MM-DD`), para filtrar fechas. */
export function periodDays(period: StatementPeriod): { fromDay: string; toDay: string } {
  const next = addMonths(period.to, 1);
  const last = new Date(Date.parse(`${next}-01T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return { fromDay: `${period.from}-01`, toDay: last };
}
