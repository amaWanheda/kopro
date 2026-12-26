/**
 * Estado que se muestra de una reserva: el guardado, más «vencida» para una
 * pendiente cuyo inicio llegó sin aprobarse y «vencida por falta de pago» para
 * una apartada cuyo plazo para pagar pasó.
 */
export type ReservationDisplayStatus =
  | "pending"
  | "expired"
  | "awaiting_payment"
  | "payment_expired"
  | "confirmed"
  | "rejected"
  | "cancelled";

export const RESERVATION_STATUS_LABELS: Record<ReservationDisplayStatus, string> = {
  pending: "Pendiente de aprobación",
  expired: "Vencida",
  awaiting_payment: "Pendiente de pago",
  payment_expired: "Vencida por falta de pago",
  confirmed: "Confirmada",
  rejected: "Rechazada",
  cancelled: "Cancelada",
};

export const ZONE_STATUS_LABELS = { active: "Activa", inactive: "Inactiva" } as const;

/** Por qué se devuelve el pago de una reserva (panel). */
export const RESERVATION_REFUND_ORIGIN_LABELS = {
  resident_cancelled: "El residente canceló dentro del plazo",
  staff_cancelled: "La administración canceló la reserva",
  maintenance: "Cierre por mantenimiento",
  late_payment: "El pago llegó tarde y no se pudo confirmar",
  extra_payment: "Pago repetido de una reserva ya pagada",
} as const;

export const REFUND_METHOD_LABELS = { bank_transfer: "Transferencia bancaria", other: "Otro" } as const;
