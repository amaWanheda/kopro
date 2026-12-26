import { Badge } from "@/components/ui/badge";
import {
  RESERVATION_STATUS_LABELS,
  type ReservationDisplayStatus,
} from "@/config/reservations";
import { formatDateTimeRange } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import { WEEKDAYS } from "@/lib/validation/reservations";
import {
  formatClock,
  type ZoneHours,
  type ZoneRules,
} from "@/server/reservations/schedule";

const minutesText = (m: number) =>
  m % 60 === 0
    ? `${m / 60} h`
    : m > 60
      ? `${Math.floor(m / 60)} h ${m % 60} min`
      : `${m} min`;

/** `14:00 a 02:00 (del día siguiente)`. */
export function hoursText(h: ZoneHours): string {
  return `${formatClock(h.opensMinute)} a ${formatClock(h.closesMinute)}${h.closesMinute < h.opensMinute ? " (del día siguiente)" : ""}`;
}

/** Horario por día de la semana, lunes primero. */
export function WeekHours({ hours }: { hours: readonly ZoneHours[] }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
      {WEEKDAYS.map(({ value, label }) => {
        const h = hours.find((x) => x.weekday === value);
        return (
          <div key={value} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0">{h ? hoursText(h) : "Cerrada"}</dd>
          </div>
        );
      })}
    </dl>
  );
}

/** Condiciones de la zona en frases cortas, iguales en el panel y en el portal. */
export function zoneConditions(zone: ZoneRules): string[] {
  return [
    `Capacidad: ${zone.capacity} ${zone.capacity === 1 ? "persona" : "personas"}.`,
    zone.minDurationMinutes === zone.maxDurationMinutes
      ? `Duración: ${minutesText(zone.minDurationMinutes)}.`
      : `Duración: de ${minutesText(zone.minDurationMinutes)} a ${minutesText(zone.maxDurationMinutes)}.`,
    zone.minAdvanceHours > 0
      ? `Reserva con ${zone.minAdvanceHours} h de anticipación como mínimo y ${zone.maxAdvanceDays} días como máximo.`
      : `Reserva con hasta ${zone.maxAdvanceDays} días de anticipación.`,
    `Máximo ${zone.maxFuturePerLot} ${zone.maxFuturePerLot === 1 ? "reserva futura" : "reservas futuras"} por lote.`,
    zone.cancelHoursBefore > 0
      ? `Puedes cancelar hasta ${zone.cancelHoursBefore} h antes del inicio.`
      : "Puedes cancelar hasta el inicio.",
    ...(zone.price > 0
      ? [
          "Si cancelas una reserva pagada dentro de ese plazo, se te devuelve todo; después del plazo, no hay devolución.",
        ]
      : []),
    ...(zone.bufferMinutes > 0
      ? [`Entre reservas quedan ${minutesText(zone.bufferMinutes)} libres.`]
      : []),
    zone.requiresApproval
      ? "La administración debe aprobar cada reserva."
      : "La reserva queda confirmada al momento.",
    zone.allowDelinquent
      ? "Pueden reservar lotes con cuotas en mora."
      : "No pueden reservar lotes con cuotas en mora.",
    zone.price > 0
      ? `Costo: ${formatCOP(zone.price)} por reserva, IVA incluido. ${zone.requiresApproval ? "Se paga cuando la administración la aprueba" : "Se paga al reservar"}: sin pago no hay reserva.`
      : "Sin costo.",
  ];
}

const STATUS_VARIANT: Record<
  ReservationDisplayStatus,
  "mint" | "butter" | "secondary" | "rose"
> = {
  confirmed: "mint",
  pending: "butter",
  awaiting_payment: "butter",
  payment_expired: "secondary",
  expired: "secondary",
  rejected: "rose",
  cancelled: "secondary",
};

export function ReservationStatusBadge({
  status,
}: {
  status: ReservationDisplayStatus;
}) {
  return (
    <Badge variant={STATUS_VARIANT[status]}>
      {RESERVATION_STATUS_LABELS[status]}
    </Badge>
  );
}

/** `19 de dic de 2026, 10:00 a. m. a 12:00 p. m.`; si termina otro día, con su fecha. */
export const rangeText = formatDateTimeRange;
