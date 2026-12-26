"use server";

import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";

import { PQR_MAX_PHOTOS, PQR_PHOTO_MAX_BYTES } from "@/config/pqr";
import { getDb } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { pqrCreateSchema, pqrIdSchema, pqrMessageSchema } from "@/lib/validation/pqr";
import { requireResidentSession } from "@/server/auth/resident-session";
import { safeErrorDetail, UserError } from "@/server/errors";
import { createResidentPqr, PQR_NOT_FOUND, replyAsResident } from "@/server/pqr";
import { assertSectionAvailable, SectionUnavailableError } from "@/server/sections";
import { ForbiddenError } from "@/server/session";

const GENERIC = "No pudimos enviar tu PQR. Intenta de nuevo.";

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

/**
 * Crea una PQR del lote y el residente de la sesión: del cliente solo llegan el
 * tipo, el asunto, la descripción y hasta 3 fotos (el servidor las vuelve a
 * comprobar por su contenido y les quita los metadatos).
 */
export async function createPqrAction(data: FormData): Promise<ActionResult<{ id: string }>> {
  try {
    assertSectionAvailable("portal", "pqr");
    const session = await requireResidentSession();
    const input = pqrCreateSchema.parse({ type: data.get("type"), subject: data.get("subject"), description: data.get("description") });
    const files = data.getAll("photos").filter((f): f is File => f instanceof File && f.size > 0);
    if (data.getAll("photos").some((f) => !(f instanceof File))) throw new UserError("Cada foto debe ser una imagen JPEG válida.", "photos");
    if (files.length > PQR_MAX_PHOTOS) throw new UserError(`Puedes adjuntar máximo ${PQR_MAX_PHOTOS} fotos.`, "photos");
    if (files.some((f) => f.size > PQR_PHOTO_MAX_BYTES)) throw new UserError("Cada foto puede pesar máximo 300 KB.", "photos");
    const photos = await Promise.all(files.map(async (f) => Buffer.from(await f.arrayBuffer())));
    const created = await createResidentPqr(getDb(), session, input, photos);
    refresh();
    return { ok: true, data: { id: created.id } };
  } catch (error) {
    return failure("createPqr", error);
  }
}

/** El residente vuelve a escribir en una PQR suya. */
export async function replyPqrAction(requestId: unknown, data: FormData): Promise<ActionResult> {
  try {
    assertSectionAvailable("portal", "pqr");
    const session = await requireResidentSession();
    const id = pqrIdSchema.safeParse(requestId);
    if (!id.success) throw new UserError(PQR_NOT_FOUND);
    const { body } = pqrMessageSchema.parse({ body: data.get("body") });
    await replyAsResident(getDb(), session, id.data, body);
    refresh();
    return { ok: true, data: null };
  } catch (error) {
    return failure("replyPqr", error);
  }
}
