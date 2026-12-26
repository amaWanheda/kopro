"use server";

import { unstable_rethrow } from "next/navigation";

import { getDb } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { circularIdSchema } from "@/lib/validation/circulars";
import { requireResidentSession } from "@/server/auth/resident-session";
import { CIRCULAR_NOT_FOUND, markCircularRead } from "@/server/circulars";
import { safeErrorDetail, UserError } from "@/server/errors";
import { assertSectionAvailable, SectionUnavailableError } from "@/server/sections";
import { ForbiddenError } from "@/server/session";

/**
 * Registra que el residente de la sesión abrió la circular (solo la primera vez).
 * La llama el detalle desde el navegador al mostrarse: no al precargar el enlace
 * ni al generar la página. No refresca la página.
 */
export async function markCircularReadAction(circularId: unknown): Promise<ActionResult<{ first: boolean }>> {
  try {
    assertSectionAvailable("portal", "circulares");
    const session = await requireResidentSession();
    const id = circularIdSchema.safeParse(circularId);
    if (!id.success) throw new UserError(CIRCULAR_NOT_FOUND);
    const first = await markCircularRead(getDb(), session, id.data);
    return { ok: true, data: { first } };
  } catch (error) {
    unstable_rethrow(error); // la redirección al ingreso
    if (error instanceof UserError || error instanceof SectionUnavailableError || error instanceof ForbiddenError) {
      return { ok: false, error: error.message };
    }
    console.error(`[portal] falló markCircularRead: ${safeErrorDetail(error)}`);
    return { ok: false, error: "No pudimos registrar la lectura." };
  }
}
