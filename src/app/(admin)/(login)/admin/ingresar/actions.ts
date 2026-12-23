"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { ADMIN_LOGIN_PATH, LOGIN_ERROR } from "@/config/auth";
import { staffLoginSchema } from "@/lib/validation/login";
import { getClientIp } from "@/server/auth/client-ip";
import { logStaffLoginReason, reasonForError } from "@/server/auth/login-reason-log";
import { getLoginDeps, logLoginFailure } from "@/server/auth/login-service";
import { getAuth } from "@/server/auth/staff-auth";
import { loginStaff } from "@/server/auth/staff-login";

/**
 * Acción pública: no hay sesión todavía. La protegen Zod, el límite de intentos
 * y un único mensaje para cualquier fallo.
 */
export async function staffLoginAction(input: unknown): Promise<{ error: string }> {
  const parsed = staffLoginSchema.safeParse(input);
  if (!parsed.success) return { error: LOGIN_ERROR };

  try {
    const result = await loginStaff(
      { ...getLoginDeps(), auth: getAuth(), headers: await headers() },
      parsed.data,
      await getClientIp(),
    );
    if (!result.ok) {
      logStaffLoginReason(result.reason);
      return { error: LOGIN_ERROR };
    }
  } catch (error) {
    logLoginFailure("staffLogin", error);
    logStaffLoginReason(reasonForError(error));
    return { error: LOGIN_ERROR };
  }
  redirect("/admin");
}

/** Cerrar sesión de la administración: borra la sesión en la base y la cookie. */
export async function staffSignOutAction(): Promise<void> {
  try {
    await getAuth().api.signOut({ headers: await headers() });
  } catch (error) {
    logLoginFailure("staffSignOut", error);
  }
  redirect(ADMIN_LOGIN_PATH);
}
