import "server-only";

import { io } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";

import { RESIDENT_LOGIN_PATH } from "@/config/auth";
import { getDb } from "@/db/client";

import { RESIDENT_SESSION_COOKIE, RESIDENT_SESSION_COOKIE_OPTIONS } from "./cookie-options";
import { getResidentSessionEnv } from "./env";
import { findResidentSession, revokeResidentSessionByToken, type ResidentSession } from "./resident-sessions";

export { lotLabel, type ResidentSession } from "./resident-sessions";

/**
 * Sesión del residente de esta petición (una sola consulta aunque la pidan el
 * layout y la página). Solo mira la cookie del portal: la de la administración
 * nunca abre el portal.
 */
export const getResidentSession = cache(async (): Promise<ResidentSession | null> => {
  // Primero las cookies: así el prerender se detiene aquí y no exige las variables de entorno.
  const token = (await cookies()).get(RESIDENT_SESSION_COOKIE)?.value;
  if (!token) return null;
  // La vigencia depende de la hora: solo al atender la petición.
  await io();
  return findResidentSession(getDb(), {
    token,
    now: new Date(),
    idleMinutes: getResidentSessionEnv().RESIDENT_SESSION_IDLE_MINUTES,
  });
});

/** Para páginas y acciones del portal: sin sesión válida, al ingreso. */
export async function requireResidentSession(): Promise<ResidentSession> {
  const session = await getResidentSession();
  if (!session) redirect(RESIDENT_LOGIN_PATH);
  return session;
}

/** Deja el token en la cookie httpOnly del portal, que dura lo mismo que la sesión. */
export async function setResidentSessionCookie(token: string, expiresAt: Date): Promise<void> {
  (await cookies()).set(RESIDENT_SESSION_COOKIE, token, { ...RESIDENT_SESSION_COOKIE_OPTIONS, expires: expiresAt });
}

/** Cierra la sesión: la borra en la base y quita la cookie. */
export async function endResidentSession(): Promise<void> {
  const store = await cookies();
  const token = store.get(RESIDENT_SESSION_COOKIE)?.value;
  if (token) await revokeResidentSessionByToken(getDb(), token);
  store.delete({ name: RESIDENT_SESSION_COOKIE, path: RESIDENT_SESSION_COOKIE_OPTIONS.path });
}
