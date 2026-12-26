import "server-only";

import { redirect } from "next/navigation";

import {
  type Area,
  COMING_SOON_LABEL,
  findSection,
  sectionGate,
  SECTION_SLUGS,
  SECTIONS,
  type SectionSlug,
} from "@/config/sections";
import { isLocalHost, parseDatabaseUrl } from "@/db/config";

/**
 * Bloqueo en el servidor de las secciones que aún no ve el cliente. El candado
 * del menú no basta: toda vía de una sección cerrada se bloquea aquí.
 *
 * - Páginas: `requireSection(área, slug)` antes de leer datos; si está cerrada,
 *   lleva a `/{área}/secciones/{slug}` («Próximamente»).
 * - Server actions: `assertSectionAvailable(área, slug)` al empezar.
 * - Route handlers: si `isSectionOpen(slug)` es falsa, responden 404 sin leer datos.
 * - Tareas en segundo plano (Inngest): comprueban `isSectionOpen(slug)` al
 *   empezar y, si está cerrada, terminan sin hacer nada. Hoy ninguna tarea es
 *   de una sección cerrada.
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

/**
 * Vista previa local: `pnpm dev`, fuera de Vercel y con la base en esta
 * máquina. `process.env.NODE_ENV` va escrito literal: `next build` lo
 * reemplaza por "production" y la función queda siempre en falso en la app
 * compilada, sin importar dónde esté la base. No hay variable de entorno propia.
 */
export function isLocalPreview(): boolean {
  if (process.env.NODE_ENV !== "development") return false;
  if (process.env.VERCEL !== undefined) return false;
  try {
    return isLocalHost(parseDatabaseUrl(process.env.DATABASE_URL).host);
  } catch {
    return false;
  }
}

function isKnownSlug(slug: string): slug is SectionSlug {
  return (SECTION_SLUGS as readonly string[]).includes(slug);
}

/** Abierta: disponible para el cliente, o con código y en la vista previa local. */
export function isSectionOpen(slug: string): boolean {
  if (!isKnownSlug(slug)) return false;
  const gate = sectionGate(slug);
  if (!gate || gate.status === "available") return true;
  return gate.built && isLocalPreview();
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
