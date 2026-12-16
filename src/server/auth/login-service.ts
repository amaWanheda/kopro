import "server-only";

import { getDb } from "@/db/client";
import { getOtpSender } from "@/server/messaging/otp-sender";

import { getAuthEnv } from "./env";
import { ResidentLoginError } from "./resident-login";
import { AuthProviderError } from "./supabase";
import type { OtpDeps } from "./otp";

/** Dependencias reales del flujo de ingreso (base, proveedor de mensajes, secretos). */
export function getOtpDeps(): OtpDeps {
  const env = getAuthEnv();
  return {
    db: getDb(),
    sender: getOtpSender(),
    documentSecret: env.DOCUMENT_HMAC_SECRET,
    otpSecret: env.OTP_HMAC_SECRET,
    now: () => new Date(),
  };
}

/**
 * Registra un fallo sin datos personales: solo el paso y el tipo de error
 * (nada de cédulas, teléfonos, códigos ni tokens).
 */
export function logLoginFailure(step: string, error: unknown): void {
  // Solo estos errores tienen mensajes propios sin datos personales.
  const detail =
    error instanceof AuthProviderError || error instanceof ResidentLoginError
      ? `${error.name}: ${error.message}`
      : `${error instanceof Error ? error.name : typeof error}${postgresDetail(error)}`;
  console.error(`[ingreso] falló ${step}: ${detail}`);
}

/** De un error de Postgres solo se toman el código SQLSTATE y la restricción. */
function postgresDetail(error: unknown): string {
  const source = error instanceof Error && error.cause ? error.cause : error;
  if (typeof source !== "object" || source === null) return "";
  const code = "code" in source && typeof source.code === "string" ? source.code : null;
  const constraint =
    "constraint_name" in source && typeof source.constraint_name === "string"
      ? source.constraint_name
      : null;
  if (!code) return "";
  return ` (postgres ${code}${constraint ? `, ${constraint}` : ""})`;
}
