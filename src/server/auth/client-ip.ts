import "server-only";

import { isIP } from "node:net";

import { headers } from "next/headers";

/**
 * IP del cliente para limitar intentos. Vercel sobrescribe `x-forwarded-for`,
 * así que el cliente no la puede falsificar. Detrás de otro proxy, revísalo.
 */
export async function getClientIp(): Promise<string> {
  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() ?? "";
  return isIP(ip) ? ip : "unknown";
}
