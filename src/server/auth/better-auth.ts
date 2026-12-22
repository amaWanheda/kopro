import "server-only";

import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";

import { accounts, sessions, users, verifications } from "@/db/schema";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/validation/password";

import type { Db } from "./types";

export type AuthConfig = {
  db: Db;
  /** BETTER_AUTH_SECRET: firma las cookies de sesión. */
  secret: string;
  /** Origen público de la app (APP_URL). */
  baseURL: string;
  /** Minutos sin actividad tras los que la sesión vence. */
  idleMinutes: number;
  /** Solo en server actions y Server Components: escribe las cookies con `cookies()` de Next. */
  nextCookies: boolean;
  /**
   * Si el usuario puede abrir una sesión (activo en `staff_members`, con su
   * proyecto activo). Si no, Better Auth no la crea y el ingreso falla.
   */
  canOpenSession: (userId: string) => Promise<boolean>;
};

/** Prefijo de las cookies (`kopro.session_token`). */
export const AUTH_COOKIE_PREFIX = "kopro";

/**
 * Cada cuánto se renueva el vencimiento de una sesión en uso. Con un minuto, la
 * sesión vence entre `idleMinutes - 1` e `idleMinutes` después de la última
 * petición: así funciona la caducidad por inactividad.
 */
export function sessionTiming(idleMinutes: number): { expiresIn: number; updateAge: number } {
  const expiresIn = idleMinutes * 60;
  return { expiresIn, updateAge: Math.min(60, Math.floor(expiresIn / 2)) };
}

/**
 * Better Auth, solo con correo y contraseña y sin registro público. No se monta
 * su manejador HTTP: la app lo llama desde el servidor (`auth.api.*`). El rol, el
 * proyecto y el estado están en `staff_members` y los comprueba la app.
 */
export function createAuth(config: AuthConfig) {
  return betterAuth({
    appName: "Kopro",
    baseURL: config.baseURL,
    secret: config.secret,
    database: drizzleAdapter(config.db, {
      provider: "mysql",
      schema: { users, sessions, accounts, verifications },
    }),
    user: { modelName: "users" },
    session: {
      modelName: "sessions",
      ...sessionTiming(config.idleMinutes),
      // Sin caché en cookie: cada petición lee la sesión en la base, así que borrarla
      // (cambio de contraseña, desactivación) la cierra al instante.
      cookieCache: { enabled: false },
    },
    account: { modelName: "accounts" },
    verification: { modelName: "verifications" },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      autoSignIn: false,
      minPasswordLength: PASSWORD_MIN_LENGTH,
      maxPasswordLength: PASSWORD_MAX_LENGTH,
    },
    advanced: {
      cookiePrefix: AUTH_COOKIE_PREFIX,
      database: { generateId: () => crypto.randomUUID() },
      // La IP no se guarda en las sesiones (Ley 1581). Los intentos se limitan en `login_attempts`.
      ipAddress: { disableIpTracking: true },
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session) => (await config.canOpenSession(session.userId)) ? undefined : false,
        },
      },
    },
    telemetry: { enabled: false },
    plugins: config.nextCookies ? [nextCookies()] : [],
  });
}

export type Auth = ReturnType<typeof createAuth>;
