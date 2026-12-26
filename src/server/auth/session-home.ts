import "server-only";

import { unstable_rethrow } from "next/navigation";

import { DATA_CONSENT_PATH } from "@/config/auth";

import { logLoginFailure } from "./login-service";
import { getResidentSessionPendingConsent } from "./resident-session";
import { getStaffSession } from "./staff-session";

/**
 * A dónde va quien ya tiene sesión, o null si debe ingresar. Usa las mismas
 * comprobaciones del portal y del panel: una sesión que allá no sirve tampoco
 * redirige aquí, y así no hay un ciclo de redirecciones. El residente sin la
 * autorización vigente va a la pantalla de autorización, que solo lo devuelve
 * aquí si la sesión dejó de ser válida.
 */
export async function findSessionHome(): Promise<"/portal" | typeof DATA_CONSENT_PATH | "/admin" | null> {
  try {
    const resident = await getResidentSessionPendingConsent();
    if (resident) return resident.dataConsentAccepted ? "/portal" : DATA_CONSENT_PATH;
    if (await getStaffSession()) return "/admin";
  } catch (error) {
    unstable_rethrow(error);
    // Si la sesión no se puede comprobar, se muestra el ingreso.
    logLoginFailure("findSessionHome", error);
  }
  return null;
}
