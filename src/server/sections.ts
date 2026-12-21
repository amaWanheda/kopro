import "server-only";

import { type Area, COMING_SOON_LABEL, isSectionAvailable } from "@/config/sections";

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
 * Bloquea en el servidor toda página, server action o route handler de una
 * sección «coming_soon» (o desconocida). El candado del menú no basta.
 */
export function assertSectionAvailable(area: Area, slug: string): void {
  if (!isSectionAvailable(area, slug)) throw new SectionUnavailableError(area, slug);
}
