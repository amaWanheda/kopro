import "server-only";

import { getDb } from "@/db/client";
import { safeErrorDetail } from "@/server/errors";

import { getLoginAttemptEnv } from "./env";
import { ResidentLoginError } from "./resident-login";
import type { LoginDeps } from "./login-attempts";

/** Dependencias reales del flujo de ingreso (base, secreto, límites). */
export function getLoginDeps(): LoginDeps {
  const env = getLoginAttemptEnv();
  return {
    db: getDb(),
    secret: env.DOCUMENT_HMAC_SECRET,
    limits: {
      windowMinutes: env.LOGIN_ATTEMPT_WINDOW_MINUTES,
      maxPerIp: env.LOGIN_MAX_FAILURES_PER_IP,
      maxPerTarget: env.LOGIN_MAX_FAILURES_PER_TARGET,
    },
    now: () => new Date(),
  };
}

/**
 * Registra un fallo sin datos personales: solo el paso y el tipo de error
 * (nada de cédulas, correos, contraseñas ni tokens).
 */
export function logLoginFailure(step: string, error: unknown): void {
  const detail =
    error instanceof ResidentLoginError ? `${error.name}: ${error.message}` : safeErrorDetail(error);
  console.error(`[ingreso] falló ${step}: ${detail}`);
}
