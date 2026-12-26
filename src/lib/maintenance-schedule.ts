import { type FrequencyUnit, FREQUENCY_UNIT_MIN_DAYS } from "@/config/maintenance";

/**
 * Calendario de un mantenimiento preventivo. Funciones puras: sin base de datos
 * ni reloj (`today` siempre llega como argumento, ya en días de Bogotá). Lo usan
 * la tarea diaria, el servidor al pausar, reanudar o editar un plan, y el
 * navegador para mostrar las próximas fechas antes de guardar.
 *
 * Las fechas son días `YYYY-MM-DD` y salen siempre de la primera fecha del plan
 * (`startOn`), nunca de la anterior: la fecha k es `startOn + k × frecuencia`.
 * En los planes por meses se conserva el día original: uno del 31 cae el último
 * día de los meses más cortos y vuelve al 31 en los demás.
 */

export type Schedule = { startOn: string; every: number; unit: FrequencyUnit };

type Parts = { year: number; month: number; day: number };

const DAY_MS = 86_400_000;

function parts(day: string): Parts {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  return { year, month, day: date };
}

function format({ year, month, day }: Parts): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

const toUtc = (day: string) => {
  const p = parts(day);
  return Date.UTC(p.year, p.month - 1, p.day);
};

const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** `day` más `days` días (pueden ser negativos). */
export function addDays(day: string, days: number): string {
  return new Date(toUtc(day) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Días de `from` a `to` (negativo si `to` es anterior). */
export function daysBetween(from: string, to: string): number {
  return Math.round((toUtc(to) - toUtc(from)) / DAY_MS);
}

/** Día válido `YYYY-MM-DD` (existe en el calendario). */
export function isCalendarDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const p = parts(day);
  return p.month >= 1 && p.month <= 12 && p.day >= 1 && p.day <= daysInMonth(p.year, p.month);
}

/** Días de una frecuencia en días o semanas. */
const stepDays = (schedule: Schedule) => schedule.every * (schedule.unit === "week" ? 7 : 1);

/** Fecha número `k` (desde 0) del plan. */
export function occurrence(schedule: Schedule, k: number): string {
  if (schedule.unit !== "month") return addDays(schedule.startOn, k * stepDays(schedule));
  const start = parts(schedule.startOn);
  const total = start.month - 1 + k * schedule.every;
  const year = start.year + Math.floor(total / 12);
  const month = (total % 12) + 1;
  return format({ year, month, day: Math.min(start.day, daysInMonth(year, month)) });
}

/** Índice de la última fecha del plan que no pasa de `day`, o -1 si `day` es anterior a la primera. */
function lastIndexOnOrBefore(schedule: Schedule, day: string): number {
  if (day < schedule.startOn) return -1;
  if (schedule.unit !== "month") return Math.floor(daysBetween(schedule.startOn, day) / stepDays(schedule));
  const start = parts(schedule.startOn);
  const end = parts(day);
  let k = Math.floor(((end.year - start.year) * 12 + (end.month - start.month)) / schedule.every);
  // Mismo mes que `day` pero un día posterior (p. ej. el 31 frente al 20): la anterior.
  while (k >= 0 && occurrence(schedule, k) > day) k--;
  return k;
}

/** Primera fecha del plan igual o posterior a `day`. */
export function firstOnOrAfter(schedule: Schedule, day: string): string {
  return occurrence(schedule, lastIndexOnOrBefore(schedule, addDays(day, -1)) + 1);
}

/** Las `count` fechas del plan desde `day` (incluido). */
export function upcomingDates(schedule: Schedule, day: string, count: number): string[] {
  const first = lastIndexOnOrBefore(schedule, addDays(day, -1)) + 1;
  return Array.from({ length: count }, (_, i) => occurrence(schedule, first + i));
}

/** Días mínimos entre dos fechas del plan (un mes cuenta como 28). La antelación debe ser menor. */
export function minIntervalDays(every: number, unit: FrequencyUnit): number {
  return every * FREQUENCY_UNIT_MIN_DAYS[unit];
}

export type PlanDue = {
  /** Fecha del plan de la orden que hay que crear: su fecha prevista y su fecha de origen. */
  dueOn: string;
  /** La siguiente fecha del plan, que queda pendiente. */
  nextOn: string;
};

/**
 * Qué orden toca crear hoy. `nextOn` es la primera fecha del plan aún sin
 * atender. Toca una fecha cuando faltan `leadDays` días o menos para ella. Si
 * hay varias (la tarea estuvo parada), solo la más reciente: nunca una orden por
 * cada fecha perdida. Null si aún no toca ninguna.
 */
export function planDue(schedule: Schedule, leadDays: number, nextOn: string, today: string): PlanDue | null {
  const k = lastIndexOnOrBefore(schedule, addDays(today, leadDays));
  if (k < 0) return null;
  const dueOn = occurrence(schedule, k);
  if (dueOn < nextOn) return null;
  return { dueOn, nextOn: occurrence(schedule, k + 1) };
}

/**
 * Próxima fecha pendiente al reanudar un plan o cerrar su orden abierta: la
 * primera fecha futura, sin recuperar las que pasaron, y nunca una ya atendida
 * (`nextOn`) ni anterior a `notBefore`. Futura es posterior a hoy: una fecha de
 * hoy ya no se crea, porque la tarea de las 5:00 la crearía mañana, atrasada.
 */
export function resumeOn(schedule: Schedule, today: string, nextOn: string | null, notBefore: string | null = null): string {
  const tomorrow = addDays(today, 1);
  const floor = [nextOn, notBefore].reduce<string>((max, d) => (d !== null && d > max ? d : max), tomorrow);
  return firstOnOrAfter(schedule, floor);
}
