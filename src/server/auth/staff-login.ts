import "server-only";

import { isAPIError } from "better-auth/api";

import { recordAudit } from "@/server/audit";

import type { Auth } from "./better-auth";
import { releaseAttempt, reserveAttempt, type LoginDeps } from "./login-attempts";
import { loadStaffSession } from "./staff-session";

/**
 * Motivo interno de un ingreso fallido. Nunca llega a la pantalla (allí el
 * mensaje es siempre el mismo): solo se registra en la terminal en desarrollo.
 */
export type StaffLoginFailure = "credentials" | "locked" | "inactive" | "unknown";

export type StaffLoginResult = { ok: true } | { ok: false; reason: StaffLoginFailure };

type SignInResult = { userId: string } | { reason: Exclude<StaffLoginFailure, "locked"> };

/**
 * Ingresa con Better Auth. Si el correo o la contraseña no coinciden:
 * `credentials`. Si el hook de sesión la impide (desactivado, invitado o con el
 * proyecto inactivo): `inactive`.
 */
async function trySignIn(
  auth: Auth,
  input: { email: string; password: string },
  requestHeaders: Headers,
): Promise<SignInResult> {
  try {
    const { user } = await auth.api.signInEmail({ body: input, headers: requestHeaders });
    return { userId: user.id };
  } catch (error) {
    if (!isAPIError(error)) throw error;
    switch (error.body?.code) {
      case "INVALID_EMAIL_OR_PASSWORD":
        return { reason: "credentials" };
      case "FAILED_TO_CREATE_SESSION":
        return { reason: "inactive" };
      default:
        return { reason: "unknown" };
    }
  }
}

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
  const result = await trySignIn(auth, input, requestHeaders);
  return "userId" in result ? result.userId : null;
}

/**
 * Ingreso de la administración con correo y contraseña. Ante un fallo devuelve
 * su motivo interno, que la pantalla no muestra. El intento cuenta contra el
 * límite por IP y por correo hasta que resulta correcto.
 */
export async function loginStaff(
  deps: LoginDeps & { auth: Auth; headers: Headers },
  input: { email: string; password: string },
  ip: string,
): Promise<StaffLoginResult> {
  const email = input.email.trim().toLowerCase();
  const attempt = await reserveAttempt(deps, [
    { scope: "staff_ip", value: ip },
    { scope: "staff_user", value: email },
  ]);
  if (!attempt) return { ok: false, reason: "locked" };

  const signIn = await trySignIn(deps.auth, { email, password: input.password }, deps.headers);
  if (!("userId" in signIn)) return { ok: false, reason: signIn.reason };
  const { userId } = signIn;

  // El proyecto en el que entra: null si aún debe elegir entre varios.
  const session = await loadStaffSession(deps.db, userId);
  await recordAudit(deps.db, { authUserId: userId }, {
    projectId: session?.projectId ?? null,
    action: "auth.login",
    entityType: "staff",
    entityId: userId,
    after: { role: session?.role ?? null },
  });
  await releaseAttempt(deps, attempt);
  return { ok: true };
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
