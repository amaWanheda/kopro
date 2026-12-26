/**
 * Textos, valores y límites de la sección «Mantenimiento» (solo panel). El
 * esquema toma de aquí sus listas. Sin costos ni pagos: la sección no maneja dinero.
 */

/**
 * `pending` → `in_progress`; desde cualquiera de los dos, `done` o `cancelled`.
 * Una orden terminada o cancelada no cambia ni se reabre.
 */
export const MAINTENANCE_STATUSES = ["pending", "in_progress", "done", "cancelled"] as const;
export type MaintenanceStatus = (typeof MAINTENANCE_STATUSES)[number];

/** Abiertas: admiten cambios, notas y fotos. */
export const MAINTENANCE_OPEN_STATUSES = ["pending", "in_progress"] as const satisfies readonly MaintenanceStatus[];

export const MAINTENANCE_STATUS_LABELS: Record<MaintenanceStatus, string> = {
  pending: "Pendiente",
  in_progress: "En curso",
  done: "Terminada",
  cancelled: "Cancelada",
};

export const MAINTENANCE_PRIORITIES = ["low", "medium", "high"] as const;
export type MaintenancePriority = (typeof MAINTENANCE_PRIORITIES)[number];

export const MAINTENANCE_PRIORITY_LABELS: Record<MaintenancePriority, string> = {
  low: "Baja",
  medium: "Media",
  high: "Alta",
};

/** `corrective`: la crea una persona. `preventive`: la crea la tarea diaria a partir de un plan. */
export const MAINTENANCE_ORIGINS = ["corrective", "preventive"] as const;
export type MaintenanceOrigin = (typeof MAINTENANCE_ORIGINS)[number];

export const MAINTENANCE_ORIGIN_LABELS: Record<MaintenanceOrigin, string> = {
  corrective: "Correctiva",
  preventive: "Preventiva",
};

/** Fotos de antes (al crear la orden) y de después (al terminarla). */
export const MAINTENANCE_PHOTO_STAGES = ["before", "after"] as const;
export type MaintenancePhotoStage = (typeof MAINTENANCE_PHOTO_STAGES)[number];

export const MAINTENANCE_PHOTO_STAGE_LABELS: Record<MaintenancePhotoStage, string> = {
  before: "Antes",
  after: "Después",
};

/** `archived`: ya no crea órdenes y no cambia más. Un plan no se borra. */
export const MAINTENANCE_PLAN_STATUSES = ["active", "paused", "archived"] as const;
export type MaintenancePlanStatus = (typeof MAINTENANCE_PLAN_STATUSES)[number];

export const MAINTENANCE_PLAN_STATUS_LABELS: Record<MaintenancePlanStatus, string> = {
  active: "Activo",
  paused: "Pausado",
  archived: "Archivado",
};

export const FREQUENCY_UNITS = ["day", "week", "month"] as const;
export type FrequencyUnit = (typeof FREQUENCY_UNITS)[number];

export const FREQUENCY_UNIT_LABELS: Record<FrequencyUnit, { one: string; many: string }> = {
  day: { one: "día", many: "días" },
  week: { one: "semana", many: "semanas" },
  month: { one: "mes", many: "meses" },
};

/**
 * Días mínimos entre dos fechas de un plan, por unidad. Un mes cuenta como 28
 * días: el más corto posible (del 31 de enero al 28 de febrero hay 28 días).
 */
export const FREQUENCY_UNIT_MIN_DAYS: Record<FrequencyUnit, number> = { day: 1, week: 7, month: 28 };

/** Solo en el panel: abierta y con la fecha prevista ya pasada. No es un estado guardado. */
export const MAINTENANCE_OVERDUE_LABEL = "Atrasada";

/** `OT-15` */
export function maintenanceLabel(number: number): string {
  return `OT-${number}`;
}

/** «Cada día», «Cada 3 meses». */
export function frequencyLabel(every: number, unit: FrequencyUnit): string {
  const label = FREQUENCY_UNIT_LABELS[unit];
  return every === 1 ? `Cada ${label.one}` : `Cada ${every} ${label.many}`;
}

export const MAINTENANCE_TITLE_MAX = 120;
export const MAINTENANCE_DESCRIPTION_MAX = 3000;
export const MAINTENANCE_LOCATION_MAX = 120;
export const MAINTENANCE_ASSIGNEE_MAX = 120;
export const MAINTENANCE_NOTE_MAX = 3000;
export const MAINTENANCE_WORK_DONE_MAX = 3000;
export const MAINTENANCE_REASON_MAX = 500;

/** Ayuda del campo del encargado: solo el nombre (Ley 1581: nada de cédulas ni teléfonos). */
export const MAINTENANCE_ASSIGNEE_HINT = "Solo el nombre de la persona o la empresa, sin cédula ni teléfono.";

/** Frecuencia de un plan: cada N días, semanas o meses. */
export const FREQUENCY_MIN = 1;
export const FREQUENCY_MAX = 60;
/** Días de antelación con que se crea la orden; siempre menos que la frecuencia. */
export const LEAD_DAYS_MIN = 0;
export const LEAD_DAYS_MAX = 30;

/** Fotos por etapa: hasta 3 de antes (al crearla) y hasta 3 de después (al terminarla). */
export const MAINTENANCE_MAX_PHOTOS = 3;
