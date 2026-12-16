import "server-only";

import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

/** HMAC-SHA256 en hex (64 caracteres), el formato que exige la base de datos. */
export function hmacHex(secret: string, message: string): string {
  return createHmac("sha256", secret).update(message, "utf8").digest("hex");
}

/**
 * Hash de la cédula para buscar al residente sin guardarla en claro.
 * Recibe solo dígitos (ya validados con Zod).
 */
export function hashDocument(secret: string, cedula: string): string {
  if (!/^\d+$/.test(cedula)) throw new Error("La cédula debe tener solo dígitos.");
  return hmacHex(secret, `document:${cedula}`);
}

/** Últimos 4 dígitos para mostrar (`•••• 4050`). */
export function documentLast4(cedula: string): string {
  if (!/^\d{4,}$/.test(cedula)) throw new Error("La cédula debe tener al menos 4 dígitos.");
  return cedula.slice(-4);
}

/**
 * Hash del código atado al reto: el mismo código en otro reto da otro hash,
 * así que un hash filtrado no sirve para otro intento.
 */
export function hashOtp(secret: string, challengeId: string, code: string): string {
  return hmacHex(secret, `otp:${challengeId}:${code}`);
}

/** Código numérico con generador criptográfico; conserva ceros a la izquierda. */
export function generateOtpCode(length: number): string {
  let code = "";
  for (let i = 0; i < length; i++) code += randomInt(0, 10).toString();
  return code;
}

/** Comparación en tiempo constante de dos hashes hex. */
export function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb);
}
