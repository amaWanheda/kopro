import type { ADJUSTMENT_KINDS } from "@/db/schema/adjustments";

export type AdjustmentKind = (typeof ADJUSTMENT_KINDS)[number];

/** Nombre de cada tipo de ajuste en el panel y en la exportación. */
export const ADJUSTMENT_KIND_LABELS: Record<AdjustmentKind, string> = {
  manual: "Ajuste manual",
  payment_reversal: "Reversión por anulación",
  credit_note: "Rebaja con nota crédito",
};
