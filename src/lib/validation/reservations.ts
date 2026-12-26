import { z } from "zod";

import { REFUND_METHODS } from "./lot-credits";

/** Días de la semana en el orden del formulario (lunes primero). 0 = domingo. */
export const WEEKDAYS = [
  { value: 1, label: "Lunes" },
  { value: 2, label: "Martes" },
  { value: 3, label: "Miércoles" },
  { value: 4, label: "Jueves" },
  { value: 5, label: "Viernes" },
  { value: 6, label: "Sábado" },
  { value: 0, label: "Domingo" },
] as const;

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const toMinute = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));

const whole = (label: string, min: number, max: number) =>
  z.coerce
    .number(`Escribe ${label}.`)
    .int(`Escribe ${label} sin decimales.`)
    .min(min, `${label[0]?.toUpperCase()}${label.slice(1)}: mínimo ${min}.`)
    .max(max, `${label[0]?.toUpperCase()}${label.slice(1)}: máximo ${max}.`);

/** Valor en pesos, entero, 0 si es gratis; con o sin puntos de miles. */
const pesos = z
  .string()
  .trim()
  .transform((v, ctx) => {
    if (v === "") return 0;
    if (!/^(\d{1,3}(\.\d{3})+|\d+)$/.test(v)) {
      ctx.addIssue({ code: "custom", message: "Escribe el costo en pesos, sin decimales (p. ej. 50.000), o 0 si es gratis." });
      return z.NEVER;
    }
    const amount = Number(v.replaceAll(".", ""));
    if (amount > 100_000_000) {
      ctx.addIssue({ code: "custom", message: "El costo es demasiado alto." });
      return z.NEVER;
    }
    return amount;
  });

const checkbox = z
  .union([z.literal("on"), z.literal("true"), z.null(), z.undefined(), z.literal("")])
  .transform((v) => v === "on" || v === "true");

const dayHours = z
  .object({ weekday: z.number().int().min(0).max(6), open: z.boolean(), opens: z.string(), closes: z.string() })
  .transform((v, ctx) => {
    if (!v.open) return null;
    if (!CLOCK.test(v.opens) || !CLOCK.test(v.closes)) {
      ctx.addIssue({ code: "custom", message: "Escribe la hora de apertura y la de cierre de cada día abierto.", path: ["hours"] });
      return z.NEVER;
    }
    const opensMinute = toMinute(v.opens);
    const closesMinute = toMinute(v.closes);
    if (opensMinute === closesMinute) {
      ctx.addIssue({ code: "custom", message: "La apertura y el cierre no pueden ser a la misma hora.", path: ["hours"] });
      return z.NEVER;
    }
    return { weekday: v.weekday, opensMinute, closesMinute };
  });

/** Zona común: todas sus condiciones. */
export const zoneSchema = z
  .object({
    name: z.string().trim().min(2, "Escribe el nombre de la zona.").max(80, "Máximo 80 caracteres."),
    description: z.string().trim().min(3, "Escribe una descripción.").max(1000, "Máximo 1.000 caracteres."),
    rules: z.string().trim().min(3, "Escribe las reglas de uso.").max(3000, "Máximo 3.000 caracteres."),
    capacity: whole("la capacidad de personas", 1, 10_000),
    minDurationMinutes: whole("la duración mínima (minutos)", 15, 1440),
    maxDurationMinutes: whole("la duración máxima (minutos)", 15, 1440),
    bufferMinutes: whole("el tiempo libre entre reservas (minutos)", 0, 1440),
    minAdvanceHours: whole("la anticipación mínima (horas)", 0, 720),
    maxAdvanceDays: whole("la anticipación máxima (días)", 1, 365),
    maxFuturePerLot: whole("el máximo de reservas futuras por lote", 1, 100),
    cancelHoursBefore: whole("las horas para cancelar", 0, 720),
    requiresApproval: checkbox,
    allowDelinquent: checkbox,
    price: pesos,
    hours: z.array(dayHours).length(7),
  })
  .superRefine((v, ctx) => {
    if (v.maxDurationMinutes < v.minDurationMinutes) {
      ctx.addIssue({ code: "custom", message: "La duración máxima no puede ser menor que la mínima.", path: ["maxDurationMinutes"] });
    }
    if (v.minAdvanceHours >= v.maxAdvanceDays * 24) {
      ctx.addIssue({ code: "custom", message: "La anticipación mínima debe ser menor que la máxima.", path: ["minAdvanceHours"] });
    }
  })
  .transform(({ hours, ...rest }) => ({ ...rest, hours: hours.filter((h) => h !== null) }));

export type ZoneInput = z.infer<typeof zoneSchema>;

/** Lee la zona del formulario del panel (`open_1`, `opens_1`, `closes_1`… por día). */
export function zoneFromForm(data: FormData): unknown {
  const text = (name: string) => (data.get(name) ?? "") as string;
  const field = (name: string) => {
    const v = data.get(name);
    return typeof v === "string" ? v : null;
  };
  return {
    name: text("name"),
    description: text("description"),
    rules: text("rules"),
    capacity: text("capacity"),
    minDurationMinutes: text("minDurationMinutes"),
    maxDurationMinutes: text("maxDurationMinutes"),
    bufferMinutes: text("bufferMinutes"),
    minAdvanceHours: text("minAdvanceHours"),
    maxAdvanceDays: text("maxAdvanceDays"),
    maxFuturePerLot: text("maxFuturePerLot"),
    cancelHoursBefore: text("cancelHoursBefore"),
    requiresApproval: field("requiresApproval"),
    allowDelinquent: field("allowDelinquent"),
    price: text("price"),
    hours: WEEKDAYS.map(({ value }) => ({
      weekday: value,
      open: data.get(`open_${value}`) === "on",
      opens: text(`opens_${value}`),
      closes: text(`closes_${value}`),
    })),
  };
}

export const zoneIdSchema = z.uuid("Zona inválida.");

export const reservationIdSchema = z.uuid("Reserva inválida.");

export const closureIdSchema = z.uuid("Cierre inválido.");

/** Fecha y hora de un `<input type="datetime-local">`, en hora de Bogotá. */
const localDateTime = (message: string) =>
  z
    .string(message)
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/, message)
    .transform((v) => ({ day: v.slice(0, 10), minute: toMinute(v.slice(11, 16)) }));

/** Cierre por mantenimiento. */
export const closureSchema = z.object({
  zoneId: zoneIdSchema,
  startsAt: localDateTime("Escribe la fecha y hora de inicio del cierre."),
  endsAt: localDateTime("Escribe la fecha y hora de fin del cierre."),
  reason: z.string().trim().min(3, "Escribe el motivo del cierre; lo verán los residentes.").max(500, "Máximo 500 caracteres."),
});

export type ClosureInput = z.infer<typeof closureSchema>;

/** Motivo de rechazar o cancelar desde el panel: lo ve el residente. */
export const statusReasonSchema = z
  .string("Escribe el motivo; lo verá el residente.")
  .trim()
  .min(3, "Escribe el motivo; lo verá el residente.")
  .max(500, "Máximo 500 caracteres.");

export const statusReasonFormSchema = z.object({ reason: statusReasonSchema });

/** Solicitud de reserva del portal. El día y la hora, en Bogotá. */
export const reservationRequestSchema = z.object({
  zoneId: zoneIdSchema,
  day: z.string().regex(DAY, "Elige el día."),
  start: z.string().regex(CLOCK, "Elige la hora de inicio.").transform(toMinute),
  durationMinutes: z.coerce.number("Elige la duración.").int("Elige la duración.").min(1, "Elige la duración.").max(1440, "Elige la duración."),
  attendees: z.coerce
    .number("Indica cuántas personas asistirán.")
    .int("Indica cuántas personas asistirán.")
    .min(1, "Indica cuántas personas asistirán.")
    .max(10_000, "Revisa el número de personas."),
});

export type ReservationRequestInput = z.infer<typeof reservationRequestSchema>;

/** Filtros de la agenda (`?zone=&day=`): un valor inválido se ignora. */
export const agendaFiltersSchema = z.object({
  zone: z.uuid().optional().catch(undefined),
  day: z.string().regex(DAY).optional().catch(undefined),
});

/**
 * Registro de la devolución del pago de una reserva, hecha fuera de Kopro:
 * fecha (Bogotá), medio y referencia opcional. Nunca números de cuenta.
 */
export const reservationRefundSchema = z.object({
  refundId: z.uuid("La devolución no es válida."),
  refundedOn: z
    .string("Escribe la fecha de la devolución.")
    .regex(DAY, "Escribe la fecha de la devolución.")
    .refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d), "La fecha no es válida."),
  method: z.enum(REFUND_METHODS, "Elige el medio de la devolución."),
  reference: z
    .string()
    .trim()
    .max(100, "La referencia no puede pasar de 100 caracteres.")
    .optional()
    .transform((v) => (v ? v : null)),
});

export type ReservationRefundInput = z.infer<typeof reservationRefundSchema>;
