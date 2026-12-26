"use server";

import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";

import { getDb } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { gateAnnouncementSchema, gateIdSchema } from "@/lib/validation/gate";
import { requireResidentSession } from "@/server/auth/resident-session";
import { safeErrorDetail, UserError } from "@/server/errors";
import { cancelGateAnnouncement, createGateAnnouncement, GATE_NOT_FOUND } from "@/server/gate";
import { assertSectionAvailable, SectionUnavailableError } from "@/server/sections";
import { ForbiddenError } from "@/server/session";

const GENERIC = "No pudimos guardar el anuncio. Intenta de nuevo.";

/** Errores para el residente: los textos nunca van al log (solo el tipo de error). */
function failure(name: string, error: unknown): ActionResult<never> {
  unstable_rethrow(error); // la redirección al ingreso
  if (error instanceof z.ZodError) {
    const fields: Record<string, string> = {};
    for (const issue of error.issues) fields[String(issue.path[0] ?? "")] ??= issue.message;
    return { ok: false, error: error.issues[0]?.message ?? "Revisa los datos.", fields };
  }
  if (error instanceof UserError) return { ok: false, error: error.message, ...(error.field ? { fields: { [error.field]: error.message } } : {}) };
  if (error instanceof SectionUnavailableError || error instanceof ForbiddenError) return { ok: false, error: error.message };
  console.error(`[portal] falló ${name}: ${safeErrorDetail(error)}`);
  return { ok: false, error: GENERIC };
}

const text = (data: FormData, name: string) => {
  const value = data.get(name);
  return typeof value === "string" ? value : undefined;
};

/** Anuncia una visita para el lote de la sesión: tipo, nombre, placa opcional y fecha o rango. */
export async function createAnnouncementAction(data: FormData): Promise<ActionResult> {
  try {
    assertSectionAvailable("portal", "porteria");
    const session = await requireResidentSession();
    const input = gateAnnouncementSchema.parse({
      kind: text(data, "kind"),
      visitorName: text(data, "visitorName"),
      plate: text(data, "plate"),
      startsOn: text(data, "startsOn"),
      endsOn: text(data, "endsOn"),
    });
    await createGateAnnouncement(getDb(), session, input);
    refresh();
    return { ok: true, data: null };
  } catch (error) {
    return failure("createGateAnnouncement", error);
  }
}

/** Cancela un anuncio propio mientras siga vigente. */
export async function cancelAnnouncementAction(announcementId: unknown): Promise<ActionResult> {
  try {
    assertSectionAvailable("portal", "porteria");
    const session = await requireResidentSession();
    const id = gateIdSchema.safeParse(announcementId);
    if (!id.success) throw new UserError(GATE_NOT_FOUND);
    await cancelGateAnnouncement(getDb(), session, id.data);
    refresh();
    return { ok: true, data: null };
  } catch (error) {
    return failure("cancelGateAnnouncement", error);
  }
}
