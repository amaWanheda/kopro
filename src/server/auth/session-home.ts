import "server-only";

import { unstable_rethrow } from "next/navigation";

import { logLoginFailure } from "./login-service";
import { getResidentSession } from "./resident-session";
import { getStaffSession } from "./staff-session";

/**
 * A dónde va quien ya tiene sesión, o null si debe ingresar. Usa las mismas
 * comprobaciones del portal y del panel: una sesión que allá no sirve tampoco
 * redirige aquí, y así no hay un ciclo de redirecciones.
 */
export async function findSessionHome(): Promise<"/portal" | "/admin" | null> {
  try {
    if (await getResidentSession()) return "/portal";
    if (await getStaffSession()) return "/admin";
  } catch (error) {
    unstable_rethrow(error);
    // Si la sesión no se puede comprobar, se muestra el ingreso.
    logLoginFailure("findSessionHome", error);
  }
  return null;
}
