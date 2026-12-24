import { z } from "zod";

import { PAYMENT_RECORD_STATUSES } from "@/config/payments";
import { currentMonthToDate } from "@/lib/dates";

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  // Sin lanzar: un valor vacío (`from=`) no debe romper la página, solo ignorarse.
  .refine((v) => {
    const date = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(v);
  })
  .optional()
  .catch(undefined);

/**
 * Filtros del panel de pagos y de su exportación, desde la URL. Un valor
 * inválido se ignora en vez de romper la página. Fechas como días de Bogotá.
 */
export const paymentFiltersSchema = z.object({
  from: day,
  to: day,
  status: z.enum(PAYMENT_RECORD_STATUSES).optional().catch(undefined),
  block: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[1-9A-Z][0-9A-Z]{0,4}$/)
    .optional()
    .catch(undefined),
  /** Lote (`12` o `4-12`) o referencia del pago. */
  q: z.string().trim().toUpperCase().max(40).catch(""),
  page: z.coerce.number().int().min(1).max(100_000).catch(1),
});

export type PaymentFilters = z.infer<typeof paymentFiltersSchema>;

const FILTER_KEYS = ["from", "to", "status", "block", "q"] as const;

type RawParams = Readonly<Record<string, string | string[] | undefined>>;

/**
 * Filtros de la URL. Sin ningún filtro (ni siquiera vacío) se usa el mes en curso
 * de Bogotá hasta hoy y `defaulted` es `true`. Un filtro vacío (`from=`) cuenta como
 * filtro: así, quien vacía las fechas consulta sin límite de fechas.
 */
export function resolvePaymentFilters(raw: RawParams, now: Date = new Date()): { filters: PaymentFilters; defaulted: boolean } {
  const defaulted = FILTER_KEYS.every((key) => raw[key] === undefined);
  const filters = paymentFiltersSchema.parse(defaulted ? { ...raw, ...currentMonthToDate(now) } : raw);
  return { filters, defaulted };
}

/**
 * Los filtros como parámetros de URL (sin la página), p. ej. para el enlace de exportar.
 * Las fechas van siempre, aunque estén vacías: sin ellas se aplicaría el mes en curso.
 */
export function paymentFiltersToParams(filters: PaymentFilters): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = filters[key];
    if (value || key === "from" || key === "to") params.set(key, value ?? "");
  }
  return params;
}
