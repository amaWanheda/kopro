import "server-only";

import { isIP } from "node:net";

import { headers } from "next/headers";

import { getTrustedIpHeader } from "./env";

/** Sin cabecera de confianza o sin IP válida: todas esas peticiones comparten el límite por IP. */
export const UNKNOWN_IP = "unknown";

/**
 * IP del cliente según la cabecera de confianza (`TRUSTED_IP_HEADER`). Sin
 * configurarla no se lee ninguna, ni siquiera `x-forwarded-for`, que el cliente
 * puede inventar. Si la cabecera trae una lista, vale la última entrada: la que
 * agregó el proxy de confianza (Vercel deja solo una, la del cliente).
 */
export function clientIpFrom(requestHeaders: Headers, trustedHeader: string): string {
  if (!trustedHeader) return UNKNOWN_IP;
  const ip = requestHeaders.get(trustedHeader)?.split(",").at(-1)?.trim() ?? "";
  return isIP(ip) ? ip : UNKNOWN_IP;
}

/** La usan los dos ingresos (residentes y administración) para limitar intentos. */
export async function getClientIp(): Promise<string> {
  return clientIpFrom(await headers(), getTrustedIpHeader());
}
