/**
 * Reglas de horario de las reservas, puras (sin base de datos ni reloj).
 *
 * - Los días, horarios y textos van en hora de Bogotá; los instantes se
 *   guardan en UTC. Colombia no tiene horario de verano: Bogotá es siempre UTC-5.
 * - Una zona abre por día de la semana (0 = domingo … 6 = sábado). Si el cierre
 *   es menor que la apertura, cierra al día siguiente (14:00 a 02:00): ese
 *   tramo pertenece al día en que abre.
 * - Una reserva ocupa de su inicio a su fin más el tiempo libre que regía al
 *   crearla; dos reservas no se cruzan si cada una deja libre su tiempo.
 * - Un cierre por mantenimiento no se puede cruzar con ninguna reserva.
 * - Una reserva con costo espera el pago con el horario apartado hasta
 *   `holdUntil`; al pasar esa hora deja de ocupar, sin tarea en segundo plano.
 */

/** Desfase fijo de Bogotá con UTC, en minutos (UTC-5, sin horario de verano). */
const BOGOTA_OFFSET_MINUTES = -5 * 60;
const MINUTE = 60_000;
const DAY_MINUTES = 24 * 60;

export type ZoneHours = { weekday: number; opensMinute: number; closesMinute: number };

export type Interval = { start: Date; end: Date };

/** Condiciones de la zona que valida el servidor al reservar. */
export type ZoneRules = {
  status: "active" | "inactive";
  capacity: number;
  minDurationMinutes: number;
  maxDurationMinutes: number;
  bufferMinutes: number;
  minAdvanceHours: number;
  maxAdvanceDays: number;
  maxFuturePerLot: number;
  cancelHoursBefore: number;
  requiresApproval: boolean;
  allowDelinquent: boolean;
  price: number;
};

/** Reserva que ocupa el horario: confirmada, pendiente cuyo inicio aún no llega o apartada mientras se paga. */
export type Occupied = Interval & { bufferMinutes: number };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** `2026-12-26` y minutos desde la medianoche de Bogotá (pueden pasar de 1440) → instante UTC. */
export function bogotaInstant(day: string, minute: number): Date {
  if (!DAY.test(day)) throw new RangeError(`Fecha inválida: ${day}`);
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d) + (minute - BOGOTA_OFFSET_MINUTES) * MINUTE);
}

/** Día de Bogotá (`2026-12-26`) de un instante. */
export function bogotaDay(instant: Date): string {
  return new Date(instant.getTime() + BOGOTA_OFFSET_MINUTES * MINUTE).toISOString().slice(0, 10);
}

/** Minutos desde la medianoche de Bogotá de un instante. */
export function bogotaMinute(instant: Date): number {
  const shifted = new Date(instant.getTime() + BOGOTA_OFFSET_MINUTES * MINUTE);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}

export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Día de la semana de un día (0 = domingo). */
export function weekdayOf(day: string): number {
  return new Date(`${day}T12:00:00Z`).getUTCDay();
}

/** `14:30` → 870. Null si no es una hora válida. */
export function parseClock(value: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** 870 → `14:30`. */
export function formatClock(minute: number): string {
  const m = ((minute % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** Tramo en que la zona abre el día `day` (puede terminar al día siguiente). Null si ese día está cerrada. */
export function openingWindow(day: string, hours: readonly ZoneHours[]): Interval | null {
  const h = hours.find((x) => x.weekday === weekdayOf(day));
  if (!h) return null;
  const closes = h.closesMinute > h.opensMinute ? h.closesMinute : h.closesMinute + DAY_MINUTES;
  return { start: bogotaInstant(day, h.opensMinute), end: bogotaInstant(day, closes) };
}

/** El tramo de apertura que contiene toda la reserva: el del día en que empieza o el del día anterior. */
export function windowContaining(start: Date, end: Date, hours: readonly ZoneHours[]): Interval | null {
  const day = bogotaDay(start);
  for (const d of [day, addDays(day, -1)]) {
    const w = openingWindow(d, hours);
    if (w && w.start <= start && end <= w.end) return w;
  }
  return null;
}

const plus = (date: Date, minutes: number) => new Date(date.getTime() + minutes * MINUTE);

const overlaps = (a: Interval, b: Interval) => a.start < b.end && b.start < a.end;

/** Se cruza con una reserva, contando el tiempo libre de las dos. */
export function clashesWithReservation(candidate: Interval, bufferMinutes: number, other: Occupied): boolean {
  return overlaps(
    { start: candidate.start, end: plus(candidate.end, bufferMinutes) },
    { start: other.start, end: plus(other.end, other.bufferMinutes) },
  );
}

/** Se cruza con un cierre por mantenimiento. */
export function clashesWithClosure(candidate: Interval, closure: Interval): boolean {
  return overlaps(candidate, closure);
}

export type ReservationRequest = Interval & { attendees: number };

export type ReservationContext = {
  zone: ZoneRules;
  hours: readonly ZoneHours[];
  now: Date;
  occupied: readonly Occupied[];
  closures: readonly Interval[];
  /** Reservas futuras (pendientes, apartadas o confirmadas) del lote en esta zona. */
  lotFutureCount: number;
};

/** Lo que ve el residente si la zona no existe, es de otro proyecto o está inactiva. */
export const ZONE_UNAVAILABLE = "Esta zona no está disponible para reservar.";

const hoursText = (minutes: number) =>
  minutes % 60 === 0 ? `${minutes / 60} ${minutes === 60 ? "hora" : "horas"}` : `${minutes} minutos`;

/**
 * Primera condición de la zona que la reserva no cumple, en palabras del
 * residente, o null si las cumple todas (la mora se comprueba aparte, con el saldo).
 */
export function reservationProblem(request: ReservationRequest, ctx: ReservationContext): string | null {
  const { zone } = ctx;
  if (zone.status !== "active") return ZONE_UNAVAILABLE;
  if (!Number.isInteger(request.attendees) || request.attendees < 1) return "Indica cuántas personas asistirán.";
  if (request.attendees > zone.capacity) return `La zona admite máximo ${zone.capacity} personas.`;
  const minutes = (request.end.getTime() - request.start.getTime()) / MINUTE;
  if (!(minutes > 0)) return "La hora de fin debe ser posterior a la de inicio.";
  if (minutes < zone.minDurationMinutes) return `La reserva debe durar al menos ${hoursText(zone.minDurationMinutes)}.`;
  if (minutes > zone.maxDurationMinutes) return `La reserva puede durar máximo ${hoursText(zone.maxDurationMinutes)}.`;
  if (request.start < plus(ctx.now, zone.minAdvanceHours * 60)) {
    return zone.minAdvanceHours === 0
      ? "Ese horario ya pasó."
      : `Debes reservar con al menos ${hoursText(zone.minAdvanceHours * 60)} de anticipación.`;
  }
  if (request.start > plus(ctx.now, zone.maxAdvanceDays * DAY_MINUTES)) {
    return `Solo se puede reservar con máximo ${zone.maxAdvanceDays} ${zone.maxAdvanceDays === 1 ? "día" : "días"} de anticipación.`;
  }
  if (!windowContaining(request.start, request.end, ctx.hours)) return "La zona no está abierta en ese horario.";
  if (ctx.closures.some((c) => clashesWithClosure(request, c))) return "La zona está cerrada por mantenimiento en ese horario.";
  if (ctx.occupied.some((o) => clashesWithReservation(request, zone.bufferMinutes, o))) return "Ese horario ya está ocupado.";
  if (ctx.lotFutureCount >= zone.maxFuturePerLot) {
    return `Tu lote ya tiene ${zone.maxFuturePerLot} ${zone.maxFuturePerLot === 1 ? "reserva futura" : "reservas futuras"} en esta zona, el máximo permitido.`;
  }
  return null;
}

/** Plazo para que el residente cancele: hasta `cancelHoursBefore` horas antes del inicio. */
export function cancelDeadline(start: Date, cancelHoursBefore: number): Date {
  return plus(start, -cancelHoursBefore * 60);
}

/** Una pendiente cuya hora de inicio llegó sin aprobarse: ya no cuenta ni ocupa. */
export function isExpiredPending(status: string, start: Date, now: Date): boolean {
  return status === "pending" && start <= now;
}

/** Una reserva apartada cuyo plazo para pagar pasó sin pago: ya no cuenta ni ocupa. */
export function isExpiredHold(status: string, holdUntil: Date | null, now: Date): boolean {
  return status === "awaiting_payment" && (holdUntil === null || holdUntil <= now);
}

/** Ocupa el horario: confirmada, pendiente que aún no vence o apartada mientras corre su plazo para pagar. */
export function occupiesSlot(status: string, start: Date, holdUntil: Date | null, now: Date): boolean {
  return (
    status === "confirmed" ||
    (status === "pending" && start > now) ||
    (status === "awaiting_payment" && holdUntil !== null && holdUntil > now)
  );
}

/** Margen tras el vencimiento del intento para que llegue el aviso de Wompi antes de liberar el horario. */
export const HOLD_GRACE_MINUTES = 10;
/** Tiempo para pagar una reserva con costo después de que la administración la aprueba. */
export const APPROVAL_PAYMENT_HOURS = 24;
/** Menos tiempo que este para pagar (antes del inicio o del fin del apartado) no alcanza: no se abre el pago. */
export const MIN_PAYMENT_MINUTES = 5;

/** Lo que ve el residente si ya no alcanza el tiempo para pagar. */
export const NO_TIME_TO_PAY = "Ya no alcanza el tiempo para pagar esta reserva.";

const atSecond = (date: Date) => new Date(Math.floor(date.getTime() / 1000) * 1000);
const earliest = (a: Date, b: Date) => (a <= b ? a : b);

/**
 * Vencimiento de un intento de pago de una reserva: la vigencia del checkout
 * del proyecto, sin pasar del fin del apartado (un reintento no lo alarga).
 * Null si queda menos de `MIN_PAYMENT_MINUTES`.
 */
export function paymentDeadline(now: Date, holdUntil: Date, checkoutTtlMinutes: number): Date | null {
  const expiresAt = atSecond(earliest(plus(now, checkoutTtlMinutes), holdUntil));
  return expiresAt.getTime() - now.getTime() >= MIN_PAYMENT_MINUTES * MINUTE ? expiresAt : null;
}

/**
 * Apartado de una reserva con costo que no requiere aprobación: el intento
 * vence con la vigencia del checkout (nunca después del inicio) y el horario
 * queda apartado 10 minutos más, para que llegue el aviso de Wompi, sin pasar
 * del inicio. Null si ya no alcanza el tiempo para pagar.
 */
export function directHold(now: Date, start: Date, checkoutTtlMinutes: number): { intentExpiresAt: Date; holdUntil: Date } | null {
  const intentExpiresAt = paymentDeadline(now, start, checkoutTtlMinutes);
  if (!intentExpiresAt) return null;
  return { intentExpiresAt, holdUntil: earliest(plus(intentExpiresAt, HOLD_GRACE_MINUTES), start) };
}

/** Apartado al aprobar una reserva con costo: 24 horas para pagar, nunca más allá del inicio. */
export function approvalHold(now: Date, start: Date): Date {
  return atSecond(earliest(plus(now, APPROVAL_PAYMENT_HOURS * 60), start));
}

/** Paso de las horas de inicio y de las duraciones que ofrece el portal. El servidor acepta cualquier minuto. */
export const SLOT_STEP_MINUTES = 30;

export type DayOption = { start: Date; durations: number[] };

/** Duraciones que ofrece el portal: de la mínima a la máxima, cada media hora, con las dos puntas. */
export function durationChoices(zone: Pick<ZoneRules, "minDurationMinutes" | "maxDurationMinutes">): number[] {
  const out: number[] = [];
  for (let m = zone.minDurationMinutes; m < zone.maxDurationMinutes; m += SLOT_STEP_MINUTES) out.push(m);
  out.push(zone.maxDurationMinutes);
  return out;
}

/**
 * Horas de inicio que el portal ofrece el día `day` (en el tramo que abre ese
 * día), cada una con las duraciones que cumplen todas las condiciones. Es solo
 * una ayuda: el servidor vuelve a comprobarlo todo al reservar.
 */
export function dayOptions(day: string, ctx: Omit<ReservationContext, "lotFutureCount">): DayOption[] {
  const window = openingWindow(day, ctx.hours);
  if (!window) return [];
  const options: DayOption[] = [];
  const full = { ...ctx, lotFutureCount: 0 };
  const durations = durationChoices(ctx.zone);
  for (let start = window.start; plus(start, ctx.zone.minDurationMinutes) <= window.end; start = plus(start, SLOT_STEP_MINUTES)) {
    const valid = durations.filter(
      (m) => reservationProblem({ start, end: plus(start, m), attendees: 1 }, full) === null,
    );
    if (valid.length > 0) options.push({ start, durations: valid });
  }
  return options;
}

/** Tramos libres del día dentro del horario (sin las reservas ni los cierres), para mostrarlos. */
export function freeIntervals(window: Interval, busy: readonly Interval[]): Interval[] {
  const sorted = [...busy].filter((b) => overlaps(b, window)).sort((a, b) => a.start.getTime() - b.start.getTime());
  const free: Interval[] = [];
  let cursor = window.start;
  for (const b of sorted) {
    if (b.start > cursor) free.push({ start: cursor, end: b.start < window.end ? b.start : window.end });
    if (b.end > cursor) cursor = b.end;
    if (cursor >= window.end) break;
  }
  if (cursor < window.end) free.push({ start: cursor, end: window.end });
  return free;
}
