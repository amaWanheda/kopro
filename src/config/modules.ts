/**
 * Catálogo de módulos activables por conjunto.
 * Lo no contratado se muestra bloqueado y también se protege en el servidor
 * (ver `src/server/modules.ts`).
 */
export const MODULE_KEYS = [
  "payments",
  "portfolio",
  "reservations",
  "pqr",
  "announcements",
  "gatehouse",
  "assemblies",
  "maintenance",
] as const;

export type ModuleKey = (typeof MODULE_KEYS)[number];

export type ModuleTier = "opcion-1" | "opcion-2" | "futuro";

export type Tone = "lavender" | "mint" | "peach" | "sky" | "butter" | "rose";

export type ModuleInfo = {
  key: ModuleKey;
  /** Segmento de URL en español. */
  slug: string;
  name: string;
  description: string;
  tier: ModuleTier;
  tone: Tone;
};

export const MODULES: Record<ModuleKey, ModuleInfo> = {
  payments: {
    key: "payments",
    slug: "pagos",
    name: "Pagos en línea",
    description: "Pago PSE, comprobantes automáticos y exportación contable.",
    tier: "opcion-1",
    tone: "mint",
  },
  portfolio: {
    key: "portfolio",
    slug: "cartera",
    name: "Cartera",
    description: "Estado de cuenta, mora, acuerdos de pago y paz y salvo.",
    tier: "opcion-2",
    tone: "peach",
  },
  reservations: {
    key: "reservations",
    slug: "reservas",
    name: "Reservas",
    description: "Salón social, BBQ y zonas comunes con calendario.",
    tier: "opcion-2",
    tone: "sky",
  },
  pqr: {
    key: "pqr",
    slug: "pqr",
    name: "PQR",
    description: "Peticiones, quejas y reclamos con seguimiento.",
    tier: "opcion-2",
    tone: "rose",
  },
  announcements: {
    key: "announcements",
    slug: "circulares",
    name: "Circulares",
    description: "Comunicados a residentes por WhatsApp y correo.",
    tier: "opcion-2",
    tone: "butter",
  },
  gatehouse: {
    key: "gatehouse",
    slug: "porteria",
    name: "Portería",
    description: "Visitantes, domicilios y correspondencia.",
    tier: "futuro",
    tone: "lavender",
  },
  assemblies: {
    key: "assemblies",
    slug: "asambleas",
    name: "Asambleas",
    description: "Convocatoria, quórum y votaciones en línea.",
    tier: "futuro",
    tone: "sky",
  },
  maintenance: {
    key: "maintenance",
    slug: "mantenimiento",
    name: "Mantenimiento",
    description: "Órdenes de trabajo y mantenimientos preventivos.",
    tier: "futuro",
    tone: "mint",
  },
};

export const LOCKED_MESSAGE = "Disponible en el plan completo";

export function isModuleEnabled(
  enabled: readonly ModuleKey[],
  key: ModuleKey,
): boolean {
  return enabled.includes(key);
}

export function findModuleBySlug(slug: string): ModuleInfo | undefined {
  return Object.values(MODULES).find((m) => m.slug === slug);
}
