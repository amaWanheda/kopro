/**
 * Secciones de la navegación del panel y del portal.
 *
 * Kopro se entrega completo y por versiones: no hay módulos activables por
 * proyecto. Una sección «coming_soon» se ve bloqueada en el menú, sin enlace,
 * y el servidor bloquea sus rutas, acciones y tareas (`src/server/sections.ts`),
 * aunque su código ya exista (`built: true`).
 *
 * Para habilitar una sección se cambia su `status` en `SECTION_GATES`, una sola
 * línea que leen a la vez el panel y el portal. No hay interruptor en el panel
 * ni variable de entorno.
 */

export type Area = "admin" | "portal";

export type SectionStatus = "available" | "coming_soon";

export type Tone = "lavender" | "mint" | "peach" | "sky" | "butter" | "rose";

export const SECTION_SLUGS = [
  "inicio",
  "lotes",
  "residentes",
  "usuarios",
  "proyectos",
  "pagos",
  "pagar",
  "facturas",
  "cuotas",
  "mora",
  "alertas",
  "recordatorios",
  "estado-de-cuenta",
  "acuerdos-de-pago",
  "paz-y-salvo",
  "reservas",
  "pqr",
  "circulares",
  "porteria",
  "asambleas",
  "mantenimiento",
] as const;

export type SectionSlug = (typeof SECTION_SLUGS)[number];

/**
 * Estado de una sección por habilitar. `built`: su código ya existe. Una
 * sección disponible siempre tiene código: `available` con `built: false` no compila.
 */
export type SectionGate = { status: "coming_soon"; built: boolean } | { status: "available"; built: true };

/**
 * ÚNICO SITIO PARA HABILITAR UNA SECCIÓN: cambia su `status` a `"available"`.
 * El panel y el portal leen de aquí. Con `built: true`, la ruta es la real
 * (`/{área}/{slug}`); sin código, `/{área}/secciones/{slug}` («Próximamente»).
 */
export const SECTION_GATES = {
  recordatorios: { status: "coming_soon", built: false },
  "estado-de-cuenta": { status: "coming_soon", built: true },
  "acuerdos-de-pago": { status: "coming_soon", built: false },
  "paz-y-salvo": { status: "coming_soon", built: true },
  reservas: { status: "coming_soon", built: true },
  pqr: { status: "coming_soon", built: true },
  circulares: { status: "coming_soon", built: true },
  porteria: { status: "coming_soon", built: true },
  asambleas: { status: "coming_soon", built: false },
  mantenimiento: { status: "coming_soon", built: true },
} as const satisfies Partial<Record<SectionSlug, SectionGate>>;

export type GatedSlug = keyof typeof SECTION_GATES;

export function sectionGate(slug: string): SectionGate | undefined {
  return Object.hasOwn(SECTION_GATES, slug) ? SECTION_GATES[slug as GatedSlug] : undefined;
}

export type SectionInfo = {
  slug: SectionSlug;
  name: string;
  description: string;
  /**
   * Ruta de la sección. Las que aún no tienen código viven en
   * `/{área}/secciones/{slug}`; las demás, en su ruta real.
   */
  href: string;
  status: SectionStatus;
  /** Su código ya existe (todas las disponibles; las «coming_soon», según `SECTION_GATES`). */
  built: boolean;
  tone: Tone;
  /** Solo para el superadmin. */
  superadminOnly?: boolean;
  /** Etiqueta corta para la barra inferior del celular, si `name` no cabe en una línea. */
  shortName?: string;
};

export const COMING_SOON_LABEL = "Próximamente";

/** Sección aún bloqueada para el cliente que se abre en la vista previa local (ver `isLocalPreview`). */
export const LOCAL_PREVIEW_LABEL = "Próximamente · solo en local";

type BaseInfo = Omit<SectionInfo, "status" | "built">;

/** Sección disponible desde siempre: no está en `SECTION_GATES`. */
function ready(info: BaseInfo): SectionInfo {
  return { ...info, status: "available", built: true };
}

/** Sección de `SECTION_GATES`: su estado y su ruta salen de esa línea. */
function gated(area: Area, slug: GatedSlug, name: string, description: string, tone: Tone): SectionInfo {
  const gate: SectionGate = SECTION_GATES[slug];
  const href = gate.built ? `/${area}/${slug}` : `/${area}/secciones/${slug}`;
  return { slug, name, description, href, status: gate.status, built: gate.built, tone };
}

export const ADMIN_SECTIONS: readonly SectionInfo[] = [
  ready({ slug: "inicio", name: "Inicio", description: "Resumen del proyecto.", href: "/admin", tone: "lavender" }),
  ready({ slug: "lotes", name: "Lotes", description: "Manzanas, lotes y su estado de cuenta.", href: "/admin/lotes", tone: "mint" }),
  ready({ slug: "residentes", name: "Residentes", description: "Residentes y su autorización de datos.", href: "/admin/residentes", tone: "sky" }),
  ready({ slug: "usuarios", name: "Usuarios", description: "Usuarios de la administración.", href: "/admin/usuarios", tone: "lavender", superadminOnly: true }),
  ready({ slug: "proyectos", name: "Proyectos", description: "Proyectos del sistema.", href: "/admin/proyectos", tone: "butter", superadminOnly: true }),
  ready({ slug: "pagos", name: "Pagos", description: "Pagos PSE, comprobantes y exportación contable.", href: "/admin/pagos", tone: "mint" }),
  ready({ slug: "cuotas", name: "Cuotas", description: "Cuotas ordinarias, extraordinarias y multas.", href: "/admin/cuotas", tone: "peach" }),
  ready({ slug: "mora", name: "Mora", description: "Tasa de mora e IBC certificado de cada mes.", href: "/admin/mora", tone: "rose" }),
  ready({ slug: "alertas", name: "Alertas de pagos", description: "Pagos que requieren revisión.", href: "/admin/alertas", tone: "butter" }),
  gated("admin", "recordatorios", "Recordatorios", "Avisos de cobro por WhatsApp, SMS y correo.", "sky"),
  gated("admin", "estado-de-cuenta", "Estado de cuenta", "Estado de cuenta descargable por lote.", "peach"),
  gated("admin", "acuerdos-de-pago", "Acuerdos de pago", "Acuerdos de pago con seguimiento de cuotas.", "mint"),
  gated("admin", "paz-y-salvo", "Paz y salvo", "Certificados de paz y salvo.", "lavender"),
  gated("admin", "reservas", "Reservas", "Zonas comunes, horarios y aprobación de reservas.", "sky"),
  gated("admin", "pqr", "PQR", "Peticiones, quejas y reclamos con seguimiento.", "lavender"),
  gated("admin", "circulares", "Circulares", "Comunicados para los residentes en el portal.", "mint"),
  gated("admin", "porteria", "Portería", "Visitantes, domicilios y correspondencia.", "lavender"),
  gated("admin", "asambleas", "Asambleas", "Convocatoria, quórum y votaciones en línea.", "sky"),
  gated("admin", "mantenimiento", "Mantenimiento", "Órdenes de trabajo y mantenimientos preventivos.", "mint"),
];

export const PORTAL_SECTIONS: readonly SectionInfo[] = [
  ready({ slug: "inicio", name: "Inicio", description: "Tu saldo y tus últimos pagos.", href: "/portal", tone: "lavender" }),
  ready({ slug: "pagar", name: "Pagar", description: "Paga tu saldo por PSE.", href: "/portal/pagar", tone: "mint" }),
  ready({ slug: "pagos", name: "Mis pagos", description: "Historial de pagos y comprobantes.", href: "/portal/pagos", tone: "sky" }),
  ready({ slug: "facturas", name: "Mis facturas", description: "Facturas electrónicas y notas crédito.", href: "/portal/facturas", tone: "butter" }),
  gated("portal", "estado-de-cuenta", "Estado de cuenta", "Tu estado de cuenta descargable.", "peach"),
  gated("portal", "paz-y-salvo", "Paz y salvo", "Descarga tu certificado de paz y salvo.", "lavender"),
  gated("portal", "reservas", "Reservas", "Reserva las zonas comunes del proyecto.", "sky"),
  gated("portal", "pqr", "PQR", "Peticiones, quejas y reclamos con seguimiento.", "lavender"),
  gated("portal", "circulares", "Circulares", "Comunicados de la administración.", "mint"),
  gated("portal", "porteria", "Visitas y paquetes", "Anuncia tus visitas y mira tus paquetes.", "sky"),
];

export const SECTIONS: Readonly<Record<Area, readonly SectionInfo[]>> = {
  admin: ADMIN_SECTIONS,
  portal: PORTAL_SECTIONS,
};

export function findSection(area: Area, slug: string): SectionInfo | undefined {
  return SECTIONS[area].find((s) => s.slug === slug);
}

/**
 * Lo que ve el cliente: la sección existe en el área y está disponible. Nunca
 * tiene en cuenta la vista previa local (para eso, `isSectionOpen` en el servidor).
 */
export function isSectionAvailable(area: Area, slug: string): boolean {
  return findSection(area, slug)?.status === "available";
}
