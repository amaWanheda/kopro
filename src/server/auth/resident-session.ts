import "server-only";

import { io } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";

import { DATA_CONSENT_PATH, RESIDENT_LOGIN_PATH } from "@/config/auth";
import { getDb } from "@/db/client";

import { RESIDENT_SESSION_COOKIE, RESIDENT_SESSION_COOKIE_OPTIONS } from "./cookie-options";
import { getResidentSessionEnv } from "./env";
import { findResidentSession, revokeResidentSessionByToken, type ResidentSession } from "./resident-sessions";

export { lotLabel, type ResidentSession } from "./resident-sessions";

/**
 * Sesión válida del residente de esta petición, AUNQUE le falte la autorización
 * de datos (una sola consulta aunque la pidan el layout y la página). Solo la usan
 * la pantalla de autorización, su acción y `findSessionHome`: el resto del portal
 * usa `getResidentSession` o `requireResidentSession`. Solo mira la cookie del
 * portal: la de la administración nunca abre el portal.
 */
export const getResidentSessionPendingConsent = cache(async (): Promise<ResidentSession | null> => {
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

/**
 * Sesión del residente para el portal: null si no hay sesión válida o si falta
 * la autorización vigente de la política de datos.
 */
export const getResidentSession = cache(async (): Promise<ResidentSession | null> => {
  const session = await getResidentSessionPendingConsent();
  return session?.dataConsentAccepted ? session : null;
});

/**
 * Para páginas y acciones del portal: sin sesión válida, al ingreso; con sesión
 * pero sin la autorización vigente, a la pantalla de autorización.
 */
export async function requireResidentSession(): Promise<ResidentSession> {
  const session = await getResidentSessionPendingConsent();
  if (!session) redirect(RESIDENT_LOGIN_PATH);
  if (!session.dataConsentAccepted) redirect(DATA_CONSENT_PATH);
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
