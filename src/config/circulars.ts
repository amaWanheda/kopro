/** Textos, valores y límites de la sección «Circulares» (panel y portal). El esquema toma de aquí sus listas. */

/**
 * `draft`: borrador, solo en el panel (se edita y se borra). `published`:
 * publicada, con número y fecha; ya no se edita ni se borra. `withdrawn`:
 * retirada con un motivo; deja de verse en el portal y no se vuelve a publicar.
 */
export const CIRCULAR_STATUSES = ["draft", "published", "withdrawn"] as const;
export type CircularStatus = (typeof CIRCULAR_STATUSES)[number];

/** `project`: todo el proyecto. `blocks`: solo las manzanas elegidas (`circular_blocks`). */
export const CIRCULAR_AUDIENCES = ["project", "blocks"] as const;
export type CircularAudience = (typeof CIRCULAR_AUDIENCES)[number];

export const CIRCULAR_STATUS_LABELS: Record<CircularStatus, string> = {
  draft: "Borrador",
  published: "Publicada",
  withdrawn: "Retirada",
};

/** «Circular 7» */
export function circularLabel(number: number): string {
  return `Circular ${number}`;
}

export const CIRCULAR_TITLE_MAX = 120;
export const CIRCULAR_BODY_MAX = 10_000;
export const CIRCULAR_REASON_MAX = 500;

/** PDF adjunto: uno por circular, de máximo 4 MB (comprobado por su contenido). */
export const CIRCULAR_PDF_MAX_BYTES = 4 * 1024 * 1024;
export const CIRCULAR_FILE_NAME_MAX = 120;

/** Manzanas que se pueden elegir en una circular. */
export const CIRCULAR_MAX_BLOCKS = 200;

/** Quien firma en el portal: nunca el nombre de la persona. */
export const CIRCULAR_PORTAL_AUTHOR = "Administración";

export const CIRCULAR_IMPORTANT_LABEL = "Importante";
export const CIRCULAR_UNREAD_LABEL = "Sin leer";

/** Destinatarios en una línea: «Todo el proyecto» o «Manzanas 1, 4 y B». */
export function audienceLabel(audience: CircularAudience, blocks: readonly string[]): string {
  if (audience === "project") return "Todo el proyecto";
  if (blocks.length === 0) return "Sin manzanas";
  if (blocks.length === 1) return `Manzana ${blocks[0]}`;
  return `Manzanas ${blocks.slice(0, -1).join(", ")} y ${blocks.at(-1)}`;
}
