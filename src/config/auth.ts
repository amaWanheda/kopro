/**
 * Reglas del ingreso del residente con código de un solo uso (OTP).
 * Ningún valor aquí es secreto: los secretos van en variables de entorno.
 */
export const OTP_CONFIG = {
  /** Dígitos del código. */
  codeLength: 6,
  /** Vigencia del código. */
  ttlMinutes: 10,
  /** Intentos de verificación por código; al agotarlos hay que pedir otro. */
  maxVerifyAttempts: 5,
  /** Espera mínima entre dos envíos al mismo residente. */
  resendCooldownSeconds: 60,
  /** Máximo de códigos por residente dentro de la ventana. */
  maxCodesPerWindow: 5,
  windowMinutes: 60,
} as const;

/**
 * Versión del texto de autorización de tratamiento de datos (Ley 1581) que el
 * residente acepta al ingresar. Cámbiala cuando cambie el texto o la política.
 */
export const DATA_CONSENT_VERSION = "ingreso-v1";

/** Cookie httpOnly que guarda el id del reto en curso entre los dos pasos. */
export const OTP_CHALLENGE_COOKIE = "otp_challenge";
