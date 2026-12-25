/**
 * Secciones de la navegación del panel y del portal.
 *
 * Kopro se entrega completo y por versiones: no hay módulos activables por
 * proyecto. Una sección «coming_soon» aún no tiene código: se ve bloqueada en
 * el menú, sin enlace, y su ruta solo muestra «Próximamente» (el servidor la
 * bloquea con `assertSectionAvailable`, en `src/server/sections.ts`).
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

export type SectionInfo = {
  slug: SectionSlug;
  name: string;
  description: string;
  /** Ruta de la sección. Las «coming_soon» viven en `/{área}/secciones/{slug}`. */
  href: string;
  status: SectionStatus;
  tone: Tone;
  /** Solo para el superadmin. */
  superadminOnly?: boolean;
  /** Etiqueta corta para la barra inferior del celular, si `name` no cabe en una línea. */
  shortName?: string;
};

export const COMING_SOON_LABEL = "Próximamente";

function comingSoon(area: Area, slug: SectionSlug, name: string, description: string, tone: Tone): SectionInfo {
  return { slug, name, description, href: `/${area}/secciones/${slug}`, status: "coming_soon", tone };
}

export const ADMIN_SECTIONS: readonly SectionInfo[] = [
  { slug: "inicio", name: "Inicio", description: "Resumen del proyecto.", href: "/admin", status: "available", tone: "lavender" },
  { slug: "lotes", name: "Lotes", description: "Manzanas, lotes y su estado de cuenta.", href: "/admin/lotes", status: "available", tone: "mint" },
  { slug: "residentes", name: "Residentes", description: "Residentes y su autorización de datos.", href: "/admin/residentes", status: "available", tone: "sky" },
  { slug: "usuarios", name: "Usuarios", description: "Usuarios de la administración.", href: "/admin/usuarios", status: "available", tone: "lavender", superadminOnly: true },
  { slug: "proyectos", name: "Proyectos", description: "Proyectos del sistema.", href: "/admin/proyectos", status: "available", tone: "butter", superadminOnly: true },
  { slug: "pagos", name: "Pagos", description: "Pagos PSE, comprobantes y exportación contable.", href: "/admin/pagos", status: "available", tone: "mint" },
  { slug: "cuotas", name: "Cuotas", description: "Cuotas ordinarias, extraordinarias y multas.", href: "/admin/cuotas", status: "available", tone: "peach" },
  { slug: "mora", name: "Mora", description: "Tasa de mora e IBC certificado de cada mes.", href: "/admin/mora", status: "available", tone: "rose" },
  { slug: "alertas", name: "Alertas de pagos", description: "Pagos que requieren revisión.", href: "/admin/alertas", status: "available", tone: "butter" },
  comingSoon("admin", "recordatorios", "Recordatorios", "Avisos de cobro por WhatsApp, SMS y correo.", "sky"),
  comingSoon("admin", "estado-de-cuenta", "Estado de cuenta", "Estado de cuenta descargable por lote.", "peach"),
  comingSoon("admin", "acuerdos-de-pago", "Acuerdos de pago", "Acuerdos de pago con seguimiento de cuotas.", "mint"),
  comingSoon("admin", "paz-y-salvo", "Paz y salvo", "Certificados de paz y salvo.", "lavender"),
  comingSoon("admin", "reservas", "Reservas", "Salón social, BBQ y zonas comunes con calendario.", "sky"),
  comingSoon("admin", "pqr", "PQR", "Peticiones, quejas y reclamos con seguimiento.", "lavender"),
  comingSoon("admin", "circulares", "Circulares", "Comunicados a residentes por WhatsApp y correo.", "mint"),
  comingSoon("admin", "porteria", "Portería", "Visitantes, domicilios y correspondencia.", "lavender"),
  comingSoon("admin", "asambleas", "Asambleas", "Convocatoria, quórum y votaciones en línea.", "sky"),
  comingSoon("admin", "mantenimiento", "Mantenimiento", "Órdenes de trabajo y mantenimientos preventivos.", "mint"),
];

export const PORTAL_SECTIONS: readonly SectionInfo[] = [
  { slug: "inicio", name: "Inicio", description: "Tu saldo y tus últimos pagos.", href: "/portal", status: "available", tone: "lavender" },
  { slug: "pagar", name: "Pagar", description: "Paga tu saldo por PSE.", href: "/portal/pagar", status: "available", tone: "mint" },
  { slug: "pagos", name: "Mis pagos", description: "Historial de pagos y comprobantes.", href: "/portal/pagos", status: "available", tone: "sky" },
  { slug: "facturas", name: "Mis facturas", description: "Facturas electrónicas y notas crédito.", href: "/portal/facturas", status: "available", tone: "butter" },
  comingSoon("portal", "estado-de-cuenta", "Estado de cuenta", "Tu estado de cuenta descargable.", "peach"),
  comingSoon("portal", "paz-y-salvo", "Paz y salvo", "Descarga tu certificado de paz y salvo.", "lavender"),
  comingSoon("portal", "reservas", "Reservas", "Salón social, BBQ y zonas comunes con calendario.", "sky"),
  comingSoon("portal", "pqr", "PQR", "Peticiones, quejas y reclamos con seguimiento.", "lavender"),
  comingSoon("portal", "circulares", "Circulares", "Comunicados de la administración.", "mint"),
];

export const SECTIONS: Readonly<Record<Area, readonly SectionInfo[]>> = {
  admin: ADMIN_SECTIONS,
  portal: PORTAL_SECTIONS,
};

export function findSection(area: Area, slug: string): SectionInfo | undefined {
  return SECTIONS[area].find((s) => s.slug === slug);
}

export function isSectionAvailable(area: Area, slug: string): boolean {
  return findSection(area, slug)?.status === "available";
}
