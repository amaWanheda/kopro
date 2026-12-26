import type { CREDIT_NOTE_ORIGINS, DIAN_STATUSES } from "@/db/schema/invoicing";

type DianStatus = (typeof DIAN_STATUSES)[number];
type CreditNoteOrigin = (typeof CREDIT_NOTE_ORIGINS)[number];

/** Estado DIAN de una factura o nota crédito en el panel. */
export const DIAN_STATUS_LABELS: Record<DianStatus, { label: string; variant: "secondary" | "sky" | "butter" | "mint" | "rose" }> = {
  draft: { label: "Borrador", variant: "secondary" },
  signed: { label: "Firmada", variant: "sky" },
  sent: { label: "Enviada a la DIAN", variant: "butter" },
  accepted: { label: "Aceptada por la DIAN", variant: "mint" },
  rejected: { label: "Rechazada por la DIAN", variant: "rose" },
};

/** De dónde sale una nota crédito. */
export const CREDIT_NOTE_ORIGIN_LABELS: Record<CreditNoteOrigin, string> = {
  payment_reversal: "Pago anulado por la pasarela",
  credit_refund: "Devolución de saldo a favor",
  manual_adjustment: "Rebaja de la administración",
  application_reversal: "Pago de la rebaja anulado por la pasarela",
  reservation_refund: "Devolución del pago de una reserva",
};
