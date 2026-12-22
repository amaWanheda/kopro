import "server-only";

import { isAPIError } from "better-auth/api";

import { recordAudit } from "@/server/audit";

import type { Auth } from "./better-auth";
import { releaseAttempt, reserveAttempt, type LoginDeps } from "./login-attempts";
import { findStaffMember } from "./staff-members";

/**
 * Ingresa con Better Auth y devuelve el id del usuario, o null si el correo o la
 * contraseña no coinciden, o si el usuario no puede abrir sesión (desactivado,
 * invitado o con el proyecto inactivo: el hook de sesión lo impide).
 */
export async function signInWithPassword(
  auth: Auth,
  input: { email: string; password: string },
  requestHeaders: Headers,
): Promise<string | null> {
  try {
    const { user } = await auth.api.signInEmail({ body: input, headers: requestHeaders });
    return user.id;
  } catch (error) {
    if (isAPIError(error)) return null;
    throw error;
  }
}

/**
 * Ingreso de la administración con correo y contraseña. Devuelve false ante
 * cualquier fallo, sin decir cuál. El intento cuenta contra el límite por IP y
 * por correo hasta que resulta correcto.
 */
export async function loginStaff(
  deps: LoginDeps & { auth: Auth; headers: Headers },
  input: { email: string; password: string },
  ip: string,
): Promise<boolean> {
  const email = input.email.trim().toLowerCase();
  const attempt = await reserveAttempt(deps, [
    { scope: "staff_ip", value: ip },
    { scope: "staff_user", value: email },
  ]);
  if (!attempt) return false;

  const userId = await signInWithPassword(deps.auth, { email, password: input.password }, deps.headers);
  if (!userId) return false;

  const member = await findStaffMember(deps.db, userId);
  await recordAudit(deps.db, { authUserId: userId }, {
    projectId: member?.projectId ?? null,
    action: "auth.login",
    entityType: "staff",
    entityId: userId,
    after: { role: member?.role ?? null },
  });
  await releaseAttempt(deps, attempt);
  return true;
}

/**
 * Cambia la contraseña de la sesión de `requestHeaders` con Better Auth y cierra
 * las demás sesiones del usuario (la actual se renueva). False si la contraseña
 * actual no es correcta.
 */
export async function changePasswordWithAuth(
  auth: Auth,
  requestHeaders: Headers,
  current: string,
  next: string,
): Promise<boolean> {
  try {
    await auth.api.changePassword({
      body: { currentPassword: current, newPassword: next, revokeOtherSessions: true },
      headers: requestHeaders,
    });
    return true;
  } catch (error) {
    if (isAPIError(error) && error.body?.code === "INVALID_PASSWORD") return false;
    throw error;
  }
}
