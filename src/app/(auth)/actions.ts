"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import {
  DATA_CONSENT_PATH,
  LAST_PROJECT_COOKIE,
  LAST_PROJECT_MAX_AGE_SECONDS,
  LOGIN_ERROR,
  RESIDENT_LOGIN_PATH,
} from "@/config/auth";
import { residentLoginSchema } from "@/lib/validation/login";
import { getClientIp } from "@/server/auth/client-ip";
import { getResidentSessionEnv } from "@/server/auth/env";
import { getLoginDeps, logLoginFailure } from "@/server/auth/login-service";
import { authenticateResident, recordResidentLogin } from "@/server/auth/resident-login";
import { endResidentSession, setResidentSessionCookie } from "@/server/auth/resident-session";
import { purgeExpiredResidentSessions } from "@/server/auth/resident-sessions";

/**
 * Solo se devuelve cuando falla: si todo va bien, redirige al portal, o a la
 * pantalla de autorización si aún no aceptó la versión vigente de la política.
 */
export type LoginActionResult = { error: string };

/**
 * Acción pública: no hay sesión todavía. La protegen Zod, el límite de intentos
 * y un único mensaje para cualquier fallo.
 */
export async function residentLoginAction(input: unknown): Promise<LoginActionResult> {
  const parsed = residentLoginSchema.safeParse(input);
  if (!parsed.success) return { error: LOGIN_ERROR };

  let home: "/portal" | typeof DATA_CONSENT_PATH;
  try {
    (await cookies()).set(LAST_PROJECT_COOKIE, parsed.data.projectId, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: RESIDENT_LOGIN_PATH,
      maxAge: LAST_PROJECT_MAX_AGE_SECONDS,
    });

    const deps = getLoginDeps();
    const env = getResidentSessionEnv();
    const target = await authenticateResident(deps, parsed.data, await getClientIp());
    if (!target) return { error: LOGIN_ERROR };

    const { token, expiresAt, dataConsentAccepted } = await recordResidentLogin(deps.db, {
      ...target,
      cedula: parsed.data.cedula,
      now: deps.now(),
      limits: { maxHours: env.RESIDENT_SESSION_MAX_HOURS, idleMinutes: env.RESIDENT_SESSION_IDLE_MINUTES },
    });
    await setResidentSessionCookie(token, expiresAt);
    home = dataConsentAccepted ? "/portal" : DATA_CONSENT_PATH;
    // Limpieza de las vencidas: si falla, el ingreso ya quedó hecho.
    await purgeExpiredResidentSessions(deps.db, deps.now(), env.RESIDENT_SESSION_IDLE_MINUTES).catch((error: unknown) =>
      logLoginFailure("purgeExpiredResidentSessions", error),
    );
  } catch (error) {
    logLoginFailure("residentLogin", error);
    return { error: LOGIN_ERROR };
  }
  redirect(home);
}

/** Cerrar sesión del residente: la revoca en la base. */
export async function signOutAction(): Promise<void> {
  await endResidentSession();
  redirect(RESIDENT_LOGIN_PATH);
}
