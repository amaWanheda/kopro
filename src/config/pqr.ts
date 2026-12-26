import { PHOTO_MAX_BYTES, PHOTO_MAX_SIDE } from "./photos";

/** Textos, valores y límites de la sección «PQR» (panel y portal). El esquema toma de aquí sus listas. */

/** Petición, queja o reclamo. */
export const PQR_TYPES = ["petition", "complaint", "claim"] as const;
export type PqrType = (typeof PQR_TYPES)[number];

/**
 * `received`: recibida, sin tramitar. `in_progress`: en trámite (la administración
 * la tomó o el residente volvió a escribir tras una respuesta). `answered`:
 * respondida. `closed`: cerrada, para siempre (no se reabre ni admite mensajes).
 */
export const PQR_STATUSES = ["received", "in_progress", "answered", "closed"] as const;
export type PqrStatus = (typeof PQR_STATUSES)[number];

export const PQR_AUTHORS = ["resident", "staff"] as const;
export type PqrAuthor = (typeof PQR_AUTHORS)[number];

/** `internal`: nota de la administración que el residente nunca ve. */
export const PQR_VISIBILITIES = ["public", "internal"] as const;
export type PqrVisibility = (typeof PQR_VISIBILITIES)[number];

export const PQR_TYPE_LABELS: Record<PqrType, string> = {
  petition: "Petición",
  complaint: "Queja",
  claim: "Reclamo",
};

export const PQR_STATUS_LABELS: Record<PqrStatus, string> = {
  received: "Recibida",
  in_progress: "En trámite",
  answered: "Respondida",
  closed: "Cerrada",
};

/** Solo en el panel: sin respuesta y con la fecha límite ya pasada. No es un estado guardado. */
export const PQR_OVERDUE_LABEL = "Vencida";

/** `PQR-12` */
export function pqrLabel(number: number): string {
  return `PQR-${number}`;
}

/** Plazo de respuesta, en días calendario. */
export const PQR_DEFAULT_RESPONSE_DAYS = 15;
export const PQR_MIN_RESPONSE_DAYS = 1;
export const PQR_MAX_RESPONSE_DAYS = 60;

export const PQR_SUBJECT_MAX = 120;
export const PQR_BODY_MAX = 3000;

/** Fotos: solo al crear, ya reducidas y en JPEG por el navegador; el servidor lo vuelve a comprobar. */
export const PQR_MAX_PHOTOS = 3;
export const PQR_PHOTO_MAX_BYTES = PHOTO_MAX_BYTES;
export const PQR_PHOTO_MAX_SIDE = PHOTO_MAX_SIDE;

/** Límites diarios por residente (día de Bogotá). */
export const PQR_DAILY_REQUESTS = 5;
export const PQR_DAILY_MESSAGES = 20;

/** Lo que ve el residente al enviar: aún no hay avisos por correo ni WhatsApp (irán con Recordatorios). */
export const PQR_PORTAL_NOTICE = "Verás la respuesta aquí.";

/** Quien responde, en el portal: nunca el nombre de la persona. */
export const PQR_STAFF_AUTHOR = "Administración";
