import { z } from "zod";

import { PAYMENT_RECORD_STATUSES } from "@/config/payments";

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => new Date(`${v}T00:00:00Z`).toISOString().startsWith(v))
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

/** Los filtros como parámetros de URL (sin la página), p. ej. para el enlace de exportar. */
export function paymentFiltersToParams(filters: PaymentFilters): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of ["from", "to", "status", "block", "q"] as const) {
    const value = filters[key];
    if (value) params.set(key, value);
  }
  return params;
}
