import { z } from "zod";

import {
  FREQUENCY_MAX,
  FREQUENCY_MIN,
  FREQUENCY_UNITS,
  LEAD_DAYS_MAX,
  LEAD_DAYS_MIN,
  MAINTENANCE_ASSIGNEE_MAX,
  MAINTENANCE_DESCRIPTION_MAX,
  MAINTENANCE_LOCATION_MAX,
  MAINTENANCE_NOTE_MAX,
  MAINTENANCE_ORIGINS,
  MAINTENANCE_PRIORITIES,
  MAINTENANCE_REASON_MAX,
  MAINTENANCE_STATUSES,
  MAINTENANCE_TITLE_MAX,
  MAINTENANCE_WORK_DONE_MAX,
} from "@/config/maintenance";
import { isCalendarDay, minIntervalDays } from "@/lib/maintenance-schedule";

/**
 * Texto libre: los saltos de línea del navegador (`\r\n`) se guardan como `\n`,
 * para que el límite cuente lo mismo aquí y en la base.
 */
const plainText = (empty: string, max: number) =>
  z
    .string(empty)
    .transform((v) => v.replace(/\r\n?/g, "\n").trim())
    .pipe(z.string().min(1, empty).max(max, `Máximo ${max.toLocaleString("es-CO")} caracteres.`));

const oneLine = (empty: string, max: number) =>
  plainText(empty, max).pipe(z.string().refine((v) => !v.includes("\n"), "Va en una sola línea."));

/** Vacío ⇒ null. */
const optionalLine = (max: number) =>
  z
    .string()
    .nullish()
    .transform((v) => (v ?? "").replace(/\r\n?/g, "\n").trim())
    .pipe(
      z
        .string()
        .max(max, `Máximo ${max.toLocaleString("es-CO")} caracteres.`)
        .refine((v) => !v.includes("\n"), "Va en una sola línea."),
    )
    .transform((v) => (v === "" ? null : v));

/** Día `YYYY-MM-DD` real, entre 2000 y 2099. */
const day = (message: string) =>
  z
    .string(message)
    .trim()
    .refine((v) => isCalendarDay(v) && v >= "2000-01-01" && v <= "2099-12-31", message);

const optionalDay = (message: string) =>
  z
    .string()
    .nullish()
    .transform((v) => (v ?? "").trim())
    .pipe(z.union([z.literal(""), day(message)]))
    .transform((v) => (v === "" ? null : v));

/** Datos comunes de una orden y de un plan. */
const workFields = {
  title: oneLine("Escribe el título.", MAINTENANCE_TITLE_MAX),
  description: plainText("Describe el trabajo.", MAINTENANCE_DESCRIPTION_MAX),
  location: oneLine("Escribe el lugar.", MAINTENANCE_LOCATION_MAX),
  priority: z.enum(MAINTENANCE_PRIORITIES, "Elige la prioridad."),
  assignee: optionalLine(MAINTENANCE_ASSIGNEE_MAX),
};

/** Crear o editar una orden. La fecha prevista es opcional (en una preventiva la exige el servidor). */
export const maintenanceOrderSchema = z.object({
  ...workFields,
  dueOn: optionalDay("Elige una fecha prevista válida."),
});

export type MaintenanceOrderInput = z.infer<typeof maintenanceOrderSchema>;

/** Terminar: qué se hizo y cuándo (que no sea futura lo comprueba el servidor con el día de Bogotá). */
export const maintenanceFinishSchema = z.object({
  workDone: plainText("Escribe qué se hizo.", MAINTENANCE_WORK_DONE_MAX),
  doneOn: day("Elige la fecha en que se hizo."),
});

export type MaintenanceFinishInput = z.infer<typeof maintenanceFinishSchema>;

export const maintenanceCancelSchema = z.object({
  reason: plainText("Escribe el motivo de la cancelación.", MAINTENANCE_REASON_MAX),
});

export const maintenanceNoteSchema = z.object({ body: plainText("Escribe la nota.", MAINTENANCE_NOTE_MAX) });

/** Crear o editar un plan. La antelación debe ser menor que la frecuencia (un mes cuenta como 28 días). */
export const maintenancePlanSchema = z
  .object({
    ...workFields,
    startOn: day("Elige la primera fecha."),
    every: z.coerce
      .number("Escribe cada cuánto.")
      .int("Escribe un número entero.")
      .min(FREQUENCY_MIN, `Mínimo ${FREQUENCY_MIN}.`)
      .max(FREQUENCY_MAX, `Máximo ${FREQUENCY_MAX}.`),
    unit: z.enum(FREQUENCY_UNITS, "Elige días, semanas o meses."),
    leadDays: z.coerce
      .number("Escribe los días de antelación.")
      .int("Escribe los días sin decimales.")
      .min(LEAD_DAYS_MIN, `Mínimo ${LEAD_DAYS_MIN} días.`)
      .max(LEAD_DAYS_MAX, `Máximo ${LEAD_DAYS_MAX} días.`),
  })
  .refine((p) => p.leadDays < minIntervalDays(p.every, p.unit), {
    message: "La antelación debe ser menor que la frecuencia.",
    path: ["leadDays"],
  });

export type MaintenancePlanInput = z.infer<typeof maintenancePlanSchema>;

export const maintenanceIdSchema = z.uuid("Registro inválido.");

/** Filtros de la lista (`?status=&priority=&origin=&overdue=1&q=&page=`). Un valor inválido se ignora. */
export const maintenanceFiltersSchema = z.object({
  status: z.enum(MAINTENANCE_STATUSES).optional().catch(undefined),
  priority: z.enum(MAINTENANCE_PRIORITIES).optional().catch(undefined),
  origin: z.enum(MAINTENANCE_ORIGINS).optional().catch(undefined),
  overdue: z
    .literal("1")
    .optional()
    .catch(undefined)
    .transform((v) => v === "1"),
  q: z.string().trim().max(MAINTENANCE_TITLE_MAX).optional().catch(undefined),
  page: z.coerce.number().int().min(1).max(100_000).catch(1),
});

export type MaintenanceFilters = z.infer<typeof maintenanceFiltersSchema>;

/** «OT-15» u «OT 15» (solo el número) y «15» (número 15 o título con «15»). Lo demás busca en el título. */
export function parseMaintenanceSearch(q: string): { number: number | null; title: string | null } {
  const text = q.trim();
  if (text === "") return { number: null, title: null };
  const labelled = /^OT\s*-?\s*(\d{1,9})$/i.exec(text);
  if (labelled) return { number: Number(labelled[1]), title: null };
  if (/^\d{1,9}$/.test(text)) return { number: Number(text), title: text };
  return { number: null, title: text };
}
