"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";

import { ADMIN_LOGIN_PATH, PASSWORD_LINK_COOKIE, PASSWORD_RESET_PATH } from "@/config/auth";
import { getLoginDeps, logLoginFailure } from "@/server/auth/login-service";
import { InvalidResetLinkError, setNewPassword } from "@/server/auth/password-reset";
import { getAuth } from "@/server/auth/staff-auth";
import { signInWithPassword } from "@/server/auth/staff-login";
import { UserError } from "@/server/errors";

type Result = { error: string; field?: "password" | "confirm" };

/**
 * Fija la nueva contraseña con el enlace del correo, cierra todas las sesiones
 * del usuario y abre una nueva en este navegador.
 */
export async function setNewPasswordAction(input: unknown): Promise<Result> {
  const cookieStore = await cookies();
  const token = cookieStore.get(PASSWORD_LINK_COOKIE)?.value ?? "";
  let signedIn: string | null;
  try {
    const { db, now } = getLoginDeps();
    const user = await setNewPassword({ db, now }, token, input);
    cookieStore.delete({ name: PASSWORD_LINK_COOKIE, path: PASSWORD_RESET_PATH });
    signedIn = await signInWithPassword(getAuth(), user, await headers());
  } catch (error) {
    if (error instanceof z.ZodError) {
      const issue = error.issues[0];
      const field = issue?.path[0] === "confirm" ? "confirm" : "password";
      return { error: issue?.message ?? "Revisa la contraseña.", field };
    }
    if (error instanceof UserError) return { error: error.message, field: "password" };
    if (error instanceof InvalidResetLinkError) {
      return { error: "El enlace venció o ya se usó. Pide uno nuevo." };
    }
    logLoginFailure("setNewPassword", error);
    return { error: "No pudimos guardar la contraseña. Intenta de nuevo." };
  }
  // La contraseña ya quedó: si no se pudo abrir la sesión, que ingrese normalmente.
  redirect(signedIn ? "/admin" : ADMIN_LOGIN_PATH);
}
