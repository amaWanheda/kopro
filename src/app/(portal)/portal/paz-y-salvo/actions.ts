"use server";

import { unstable_rethrow } from "next/navigation";

import { getDb } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";
import { todayInBogota } from "@/lib/dates";
import { requireResidentSession } from "@/server/auth/resident-session";
import { safeErrorDetail } from "@/server/errors";
import { issueResidentCertificate, PEACE_UNAVAILABLE } from "@/server/peace-certificates";
import { assertSectionAvailable, SectionUnavailableError } from "@/server/sections";

/**
 * Emite (o devuelve el vigente) el paz y salvo del residente. Proyecto, lote y
 * residente salen de la sesión: del cliente no llega nada. Devuelve la ruta de descarga.
 */
export async function issueResidentCertificateAction(): Promise<ActionResult<{ downloadHref: string }>> {
  try {
    assertSectionAvailable("portal", "paz-y-salvo");
    const session = await requireResidentSession();
    const result = await issueResidentCertificate(getDb(), session, todayInBogota());
    if (result.ok) return { ok: true, data: { downloadHref: `/portal/paz-y-salvo/${result.certificate.id}/descargar` } };
    const { status } = result;
    return {
      ok: false,
      error: status.kind === "unavailable" ? status.message : "Tienes cuotas vencidas pendientes: paga para descargar tu paz y salvo.",
    };
  } catch (error) {
    unstable_rethrow(error); // la redirección al ingreso
    if (error instanceof SectionUnavailableError) return { ok: false, error: error.message };
    console.error(`[portal] falló la emisión del paz y salvo: ${safeErrorDetail(error)}`);
    return { ok: false, error: PEACE_UNAVAILABLE };
  }
}
