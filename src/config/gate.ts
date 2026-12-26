/**
 * Textos, valores y límites de la sección «Portería» (panel) y «Visitas y
 * paquetes» (portal). El esquema toma de aquí sus listas.
 */

/** Visita, domicilio o servicio (técnico, mudanza…). */
export const GATE_VISIT_KINDS = ["visit", "delivery", "service"] as const;
export type GateVisitKind = (typeof GATE_VISIT_KINDS)[number];

export const GATE_VISIT_KIND_LABELS: Record<GateVisitKind, string> = {
  visit: "Visita",
  delivery: "Domicilio",
  service: "Servicio",
};

/**
 * Anuncio del residente. `active`: vigente mientras no pase su última fecha y el
 * residente siga en el lote (eso se calcula al consultar). `cancelled`: lo canceló.
 */
export const GATE_ANNOUNCEMENT_STATUSES = ["active", "cancelled"] as const;
export type GateAnnouncementStatus = (typeof GATE_ANNOUNCEMENT_STATUSES)[number];

/** Resultado en la entrada: entró, o no se le permitió el ingreso. */
export const GATE_VISIT_OUTCOMES = ["entered", "denied"] as const;
export type GateVisitOutcome = (typeof GATE_VISIT_OUTCOMES)[number];

/** Quién autorizó una visita no anunciada. */
export const GATE_AUTHORIZERS = ["resident", "administration"] as const;
export type GateAuthorizer = (typeof GATE_AUTHORIZERS)[number];

export const GATE_AUTHORIZER_LABELS: Record<GateAuthorizer, string> = {
  resident: "El residente",
  administration: "La administración",
};

/** Estado de una visita, calculado de sus fechas (no se guarda). */
export type GateVisitStatus = "inside" | "left" | "denied" | "voided";

export const GATE_VISIT_STATUS_LABELS: Record<GateVisitStatus, string> = {
  inside: "Adentro",
  left: "Salió",
  denied: "No se permitió el ingreso",
  voided: "Anulada",
};

export const GATE_PACKAGE_STATUSES = ["pending", "delivered", "returned"] as const;
export type GatePackageStatus = (typeof GATE_PACKAGE_STATUSES)[number];

export const GATE_PACKAGE_STATUS_LABELS: Record<GatePackageStatus, string> = {
  pending: "Por entregar",
  delivered: "Entregado",
  returned: "Devuelto",
};

/** Largos máximos (los mismos en Zod y en los checks de la base). */
export const GATE_NAME_MAX = 80;
export const GATE_PLATE_MAX = 10;
export const GATE_REASON_MAX = 300;
export const GATE_PACKAGE_DESCRIPTION_MAX = 120;
export const GATE_CARRIER_MAX = 60;

/** Anuncios: rango de hasta 30 días, hasta 60 días de antelación, máximo 20 vigentes por residente y lote. */
export const GATE_ANNOUNCEMENT_MAX_DAYS = 30;
export const GATE_ANNOUNCEMENT_MAX_ADVANCE_DAYS = 60;
export const GATE_MAX_ACTIVE_ANNOUNCEMENTS = 20;

/** El portero ve en el historial solo los últimos 7 días (hoy incluido); superadmin, admin y consejo, todo. */
export const GATE_PORTERO_HISTORY_DAYS = 7;

/**
 * Días tras el cierre (salida, rechazo, anulación, entrega o devolución; en un
 * anuncio, su última fecha o su cancelación) tras los cuales la tarea diaria
 * borra el nombre, la placa y los textos libres. Se conservan lote, tipo, fechas y estado.
 */
export const GATE_RETENTION_DAYS = 90;

/** Ayuda junto a los campos de texto (Ley 1581: solo los datos necesarios). */
export const GATE_PRIVACY_HINT = "No escribas cédula, teléfono ni otros datos de la persona.";

/** Lo que se muestra en lugar de un texto ya borrado a los 90 días. */
export const GATE_PURGED_TEXT = "Dato borrado";

/** Cuántas filas muestra el portal en cada lista (las más recientes). */
export const GATE_PORTAL_LIST_LIMIT = 50;
