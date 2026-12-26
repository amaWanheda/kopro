"use server";

import { redirect } from "next/navigation";

import { RESIDENT_LOGIN_PATH } from "@/config/auth";
import { getDb } from "@/db/client";
import { dataConsentSchema } from "@/lib/validation/login";
import { acceptDataConsent } from "@/server/auth/data-consent";
import { logLoginFailure } from "@/server/auth/login-service";
import { getResidentSessionPendingConsent } from "@/server/auth/resident-session";

/** Solo se devuelve cuando no se guardó: si todo va bien, redirige al portal. */
export type DataConsentActionResult = {
  error: string;
  /** La política cambió mientras la leía: hay que mostrar la nueva. */
  stale?: true;
};

const STALE_POLICY_ERROR =
  "La política de tratamiento de datos cambió. Lee la versión nueva y vuelve a autorizar.";
const SAVE_ERROR = "No pudimos guardar tu autorización. Intenta de nuevo en unos minutos.";

/**
 * El residente acepta la política vigente. Valida la casilla y la versión que se
 * le mostró; el proyecto y el residente salen de su sesión, nunca del cliente.
 */
export async function acceptDataConsentAction(input: unknown): Promise<DataConsentActionResult> {
  const parsed = dataConsentSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? SAVE_ERROR };
  }

  const session = await getResidentSessionPendingConsent();
  if (!session) redirect(RESIDENT_LOGIN_PATH);

  if (!session.dataConsentAccepted) {
    let result;
    try {
      result = await acceptDataConsent(getDb(), {
        projectId: session.projectId,
        residentId: session.residentId,
        shownVersion: parsed.data.version,
        now: new Date(),
      });
    } catch (error) {
      logLoginFailure("acceptDataConsent", error);
      return { error: SAVE_ERROR };
    }
    if (result === "stale_version") return { error: STALE_POLICY_ERROR, stale: true };
    if (result === "not_found") redirect(RESIDENT_LOGIN_PATH);
  }
  redirect("/portal");
}
