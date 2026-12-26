/** Fechas siempre en la zona horaria de Colombia. */
export const TIME_ZONE = "America/Bogota";

const dateFormatter = new Intl.DateTimeFormat("es-CO", {
  timeZone: TIME_ZONE,
  day: "numeric",
  month: "short",
  year: "numeric",
});

const periodFormatter = new Intl.DateTimeFormat("es-CO", {
  timeZone: TIME_ZONE,
  month: "long",
  year: "numeric",
});

/** `16 de dic de 2026` */
export function formatDate(date: Date): string {
  return dateFormatter.format(date).replace(/\./g, "");
}

const dateTimeFormatter = new Intl.DateTimeFormat("es-CO", {
  timeZone: TIME_ZONE,
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** `18 de dic de 2026, 10:30 a. m.` en hora de Colombia. */
export function formatDateTime(date: Date): string {
  return dateTimeFormatter.format(date).replace(/(?<=[a-z])\.(?= de)/g, "");
}

const timeFormatter = new Intl.DateTimeFormat("es-CO", {
  timeZone: TIME_ZONE,
  hour: "numeric",
  minute: "2-digit",
});

/** `10:30 a. m.` en hora de Colombia. */
export function formatTime(date: Date): string {
  return timeFormatter.format(date);
}

/**
 * Tramo de fecha y hora en Colombia: `29 de dic de 2026, 10:00 a. m. a 11:30 a. m.`;
 * si termina otro día, con su fecha.
 */
export function formatDateTimeRange(start: Date, end: Date): string {
  const sameDay = toBogotaDay(start) === toBogotaDay(end);
  return `${formatDateTime(start)} a ${sameDay ? formatTime(end) : formatDateTime(end)}`;
}

/** Periodo de facturación: `Diciembre de 2026`. */
export function formatPeriod(date: Date): string {
  const text = periodFormatter.format(date);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const isoDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Día en Colombia como `2026-12-16`, para campos de fecha. */
export function toBogotaDay(date: Date): string {
  return isoDateFormatter.format(date);
}

/** Año en Colombia. */
export function bogotaYear(date: Date): number {
  return Number(toBogotaDay(date).slice(0, 4));
}

export function todayInBogota(): string {
  return toBogotaDay(new Date());
}

/**
 * Mes en curso en Bogotá hasta hoy, ambos días incluidos: el 24 de diciembre,
 * `{ from: "2026-12-01", to: "2026-12-24" }`. Nunca con UTC ni con la hora del navegador.
 */
export function currentMonthToDate(now: Date = new Date()): { from: string; to: string } {
  const to = toBogotaDay(now);
  return { from: `${to.slice(0, 8)}01`, to };
}

/**
 * Un día guardado como `2026-12-01` (columna `date`) a medio día UTC: así, en
 * Bogotá (UTC-5), sigue siendo el mismo día. `new Date("2026-12-01")` sería
 * medianoche UTC, que en Bogotá es aún el 30 de noviembre.
 */
function fromDay(day: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new RangeError(`Fecha inválida: ${day}`);
  return new Date(`${day}T12:00:00Z`);
}

/** `2026-12-01` → `Diciembre de 2026`. */
export function formatPeriodDay(day: string): string {
  return formatPeriod(fromDay(day));
}

/** `2026-12-20` → `20 de dic de 2026`. */
export function formatDay(day: string): string {
  return formatDate(fromDay(day));
}

const DATETIME_TEXT = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?)$/;

/**
 * Valor DATETIME de MariaDB guardado en UTC. Las columnas de Drizzle ya llegan
 * como `Date`, pero una expresión SQL cruda (`coalesce`, uniones) llega como
 * texto `2026-12-18 04:30:00.000` sin zona: `new Date(texto)` lo leería como
 * hora local del servidor. Aquí se lee siempre como UTC.
 */
export function parseUtcDateTime(value: Date | string): Date {
  if (value instanceof Date) return value;
  const match = DATETIME_TEXT.exec(value.trim());
  if (!match) throw new RangeError(`Fecha y hora inválida: ${value}`);
  const date = new Date(`${match[1]}T${match[2]}Z`);
  if (Number.isNaN(date.getTime())) throw new RangeError(`Fecha y hora inválida: ${value}`);
  return date;
}
