import "server-only";

import { createHmac } from "node:crypto";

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
