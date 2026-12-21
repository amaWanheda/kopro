/**
 * Tipos de cargo de un lote. Solo la cuota ordinaria genera intereses de mora;
 * la extraordinaria y la multa, no.
 */
export const FEE_KINDS = ["ordinary", "extraordinary", "fine"] as const;

export type FeeKind = (typeof FEE_KINDS)[number];

/** Los que se generan para todos los lotes con residente; la multa es de un solo lote. */
export const GENERATED_FEE_KINDS = ["ordinary", "extraordinary"] as const satisfies readonly FeeKind[];

export type GeneratedFeeKind = (typeof GENERATED_FEE_KINDS)[number];

/** Meses que abarca como máximo una generación de cuotas (mes desde a mes hasta, ambos incluidos). */
export const MAX_GENERATION_MONTHS = 24;

/** Meses hacia adelante, desde el mes en curso, que ofrece «Desde» al generar cuotas. */
export const GENERATION_HORIZON_MONTHS = 24;

/** Etiqueta corta (tablas, filtros). */
export const FEE_KIND_LABELS: Record<FeeKind, string> = {
  ordinary: "Ordinaria",
  extraordinary: "Extraordinaria",
  fine: "Multa",
};

/** Etiqueta del concepto (portal, comprobantes, exportación). */
export const FEE_CONCEPT_LABELS: Record<FeeKind, string> = {
  ordinary: "Cuota ordinaria",
  extraordinary: "Cuota extraordinaria",
  fine: "Multa",
};
