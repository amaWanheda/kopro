/** Estado que se muestra de una reserva: el guardado, más «vencida» para una pendiente cuyo inicio llegó sin aprobarse. */
export type ReservationDisplayStatus = "pending" | "expired" | "confirmed" | "rejected" | "cancelled";

export const RESERVATION_STATUS_LABELS: Record<ReservationDisplayStatus, string> = {
  pending: "Pendiente de aprobación",
  expired: "Vencida",
  confirmed: "Confirmada",
  rejected: "Rechazada",
  cancelled: "Cancelada",
};

export const ZONE_STATUS_LABELS = { active: "Activa", inactive: "Inactiva" } as const;
