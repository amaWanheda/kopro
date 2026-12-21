"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import {
  LAST_PROJECT_COOKIE,
  LAST_PROJECT_MAX_AGE_SECONDS,
  LOGIN_ERROR,
  RESIDENT_LOGIN_PATH,
} from "@/config/auth";
import { residentLoginSchema } from "@/lib/validation/login";
import { getClientIp } from "@/server/auth/client-ip";
import { getLoginDeps, logLoginFailure } from "@/server/auth/login-service";
import { authenticateResident, recordResidentLogin } from "@/server/auth/resident-login";
import {
  createSupabaseServerClient,
  establishSession,
  prepareResidentAuthUser,
} from "@/server/auth/supabase";

/** Solo se devuelve cuando falla: si todo va bien, redirige al portal. */
export type LoginActionResult = { error: string };

/**
 * Acción pública: no hay sesión todavía. La protegen Zod, el límite de intentos
 * y un único mensaje para cualquier fallo.
 */
export async function residentLoginAction(input: unknown): Promise<LoginActionResult> {
  const parsed = residentLoginSchema.safeParse(input);
  if (!parsed.success) return { error: LOGIN_ERROR };

  try {
    (await cookies()).set(LAST_PROJECT_COOKIE, parsed.data.projectId, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: RESIDENT_LOGIN_PATH,
      maxAge: LAST_PROJECT_MAX_AGE_SECONDS,
    });

    const deps = getLoginDeps();
    const target = await authenticateResident(deps, parsed.data, await getClientIp());
    if (!target) return { error: LOGIN_ERROR };

    const { userId, tokenHash } = await prepareResidentAuthUser(target);
    await recordResidentLogin(deps.db, { ...target, authUserId: userId, now: deps.now() });
    await establishSession(tokenHash);
  } catch (error) {
    logLoginFailure("residentLogin", error);
    return { error: LOGIN_ERROR };
  }
  redirect("/portal");
}

/** Cerrar sesión del residente. */
export async function signOutAction(): Promise<void> {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  redirect(RESIDENT_LOGIN_PATH);
}
