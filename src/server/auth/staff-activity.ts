import "server-only";

import { timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { SUPABASE_COOKIE_OPTIONS } from "./cookie-options";
import { hmacHex } from "./crypto";

/**
 * Última actividad en el panel. Supabase no cierra sesiones por inactividad en
 * todos los planes, así que la app la lleva en una cookie httpOnly firmada con
 * HMAC y ligada al usuario: no se puede inventar ni pasar a otra cuenta.
 */
export const STAFF_ACTIVITY_COOKIE = "staff_activity";

/** Motivo en la URL del ingreso, para explicar por qué se cerró la sesión. */
export const IDLE_LOGOUT_REASON = "inactividad";

const configSchema = z.object({
  DOCUMENT_HMAC_SECRET: z.string().min(32),
  STAFF_SESSION_IDLE_MINUTES: z.coerce.number().int().min(1).default(480),
});

export type ActivityConfig = { secret: string; idleMinutes: number };

/** Sin lanzar errores (lo usa el proxy). Null si falta la configuración: el panel queda cerrado. */
export function getActivityConfig(): ActivityConfig | null {
  const parsed = configSchema.safeParse(process.env);
  if (!parsed.success) return null;
  return { secret: parsed.data.DOCUMENT_HMAC_SECRET, idleMinutes: parsed.data.STAFF_SESSION_IDLE_MINUTES };
}

function signature(secret: string, userId: string, at: number): string {
  return hmacHex(secret, `staff-activity:${userId}:${at}`);
}

export function signActivity(config: ActivityConfig, userId: string, now: Date): string {
  const at = now.getTime();
  return `${at}.${signature(config.secret, userId, at)}`;
}

/** La sesión sigue viva si la última actividad firmada es de este usuario y está dentro del plazo. */
export function isActivityFresh(
  config: ActivityConfig,
  value: string | undefined,
  userId: string,
  now: Date,
): boolean {
  const match = /^(\d{1,15})\.([0-9a-f]{64})$/.exec(value ?? "");
  if (!match) return false;
  const at = Number(match[1]);
  const expected = Buffer.from(signature(config.secret, userId, at), "hex");
  if (!timingSafeEqual(expected, Buffer.from(match[2] ?? "", "hex"))) return false;
  const idleMs = now.getTime() - at;
  // Un minuto de margen por si los relojes no coinciden; más adelante no vale.
  return idleMs >= -60_000 && idleMs <= config.idleMinutes * 60_000;
}

export function activityCookieOptions(config: ActivityConfig) {
  return { ...SUPABASE_COOKIE_OPTIONS, maxAge: config.idleMinutes * 60 };
}
