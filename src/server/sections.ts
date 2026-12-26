import "server-only";

import { redirect } from "next/navigation";

import { type Area, COMING_SOON_LABEL, findSection, SECTIONS, type SectionSlug } from "@/config/sections";

import { isLocalPreview, isSectionOpen } from "./section-open";

// Sin dependencias de Next.js, para que también las usen los comandos de la terminal (`pnpm admin:create`).
export { isLocalPreview, isSectionOpen };

/**
 * Bloqueo en el servidor de las secciones que aún no ve el cliente. El candado
 * del menú no basta: toda vía de una sección cerrada se bloquea aquí.
 *
 * - Páginas: `requireSection(área, slug)` antes de leer datos; si está cerrada,
 *   lleva a `/{área}/secciones/{slug}` («Próximamente»).
 * - Server actions: `assertSectionAvailable(área, slug)` al empezar.
 * - Route handlers: si `isSectionOpen(slug)` es falsa, responden 404 sin leer datos.
 * - Tareas en segundo plano (Inngest): comprueban `isSectionOpen(slug)` al
 *   empezar y, si está cerrada, terminan sin hacer nada (p. ej. la tarea
 *   diaria de Mantenimiento).
 *
 * Una sección con código (`built: true`) aún bloqueada se abre solo en la vista
 * previa local (`isLocalPreview`), para probarla antes de habilitarla.
 */

export class SectionUnavailableError extends Error {
  constructor(
    public readonly area: Area,
    public readonly slug: string,
  ) {
    super(`${COMING_SOON_LABEL}: esta sección aún no está disponible.`);
    this.name = "SectionUnavailableError";
  }
}

/** Para las server actions: la sección existe en el área y está abierta. */
export function assertSectionAvailable(area: Area, slug: string): void {
  if (!findSection(area, slug) || !isSectionOpen(slug)) throw new SectionUnavailableError(area, slug);
}

/** Para las páginas, antes de leer datos: si la sección está cerrada, a «Próximamente». */
export function requireSection(area: Area, slug: SectionSlug): void {
  if (!findSection(area, slug) || !isSectionOpen(slug)) redirect(`/${area}/secciones/${slug}`);
}

/**
 * Secciones del área aún bloqueadas para el cliente que se abren en la vista
 * previa local. Los layouts (de servidor) se las pasan al menú y a las cuadrículas.
 */
export function localPreviewSlugs(area: Area): SectionSlug[] {
  if (!isLocalPreview()) return [];
  return SECTIONS[area].filter((s) => s.status === "coming_soon" && s.built).map((s) => s.slug);
}
