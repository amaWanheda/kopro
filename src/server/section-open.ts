import "server-only";

import { sectionGate, SECTION_SLUGS, type SectionSlug } from "@/config/sections";
import { isLocalHost, parseDatabaseUrl } from "@/db/config";

/*
 * Si una sección está abierta, sin dependencias de Next.js: lo usan las páginas
 * y acciones (por medio de `sections.ts`) y los comandos de la terminal, como
 * `pnpm admin:create` al asignar el rol portero.
 */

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

