import "server-only";

import { brand } from "@/config/brand";
import { getDb } from "@/db/client";

import { createAuth, type Auth } from "./better-auth";
import { getStaffAuthEnv } from "./env";
import type { LinkSettings } from "./password-links";
import { isActiveStaffUser } from "./staff-members";

let app: Auth | null = null;
let proxyAuth: Auth | null = null;

function build(nextCookies: boolean): Auth {
  const env = getStaffAuthEnv();
  const db = getDb();
  return createAuth({
    db,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.APP_URL,
    idleMinutes: env.STAFF_SESSION_IDLE_MINUTES,
    nextCookies,
    canOpenSession: (userId) => isActiveStaffUser(db, userId),
  });
}

/** Para server actions y Server Components: escribe las cookies con `cookies()` de Next. */
export function getAuth(): Auth {
  app ??= build(true);
  return app;
}

/** Para el proxy: devuelve las cookies en los encabezados de la respuesta. */
export function getProxyAuth(): Auth {
  proxyAuth ??= build(false);
  return proxyAuth;
}

/** Origen y vigencias de los enlaces de invitación y de restablecimiento. */
export function getLinkSettings(): LinkSettings {
  const env = getStaffAuthEnv();
  return {
    appUrl: env.APP_URL,
    appName: brand.name,
    invitationTtlHours: env.STAFF_INVITATION_TTL_HOURS,
    resetTtlMinutes: env.STAFF_RESET_TTL_MINUTES,
  };
}
