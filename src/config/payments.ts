/** Estado de un pago en el panel, el portal y la exportación. Se deriva de los datos inmutables. */
export const PAYMENT_RECORD_STATUSES = ["applied", "unapplied", "reversed", "declined"] as const;

export type PaymentRecordStatus = (typeof PAYMENT_RECORD_STATUSES)[number];

export const PAYMENT_RECORD_STATUS_LABELS: Record<PaymentRecordStatus, string> = {
  applied: "Aplicado",
  unapplied: "Pendiente de aplicar",
  reversed: "Anulado",
  declined: "Rechazado",
};

/** Medio de pago que informa Wompi (`payment_method_type`), en palabras del residente. */
const PAYMENT_METHOD_LABELS: Record<string, string> = {
  PSE: "PSE",
  CARD: "Tarjeta",
  NEQUI: "Nequi",
  BANCOLOMBIA_TRANSFER: "Botón Bancolombia",
  BANCOLOMBIA_QR: "QR Bancolombia",
  DAVIPLATA: "Daviplata",
};

export function paymentMethodLabel(method: string | null): string {
  if (!method || method === "DESCONOCIDO") return "No informado";
  return PAYMENT_METHOD_LABELS[method] ?? method;
}
