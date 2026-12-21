import "server-only";

import { z } from "zod";

const appUrlSchema = z
  .url({ protocol: /^https?$/ })
  .transform((url) => new URL(url).origin);

let cached: string | null = null;

/**
 * Origen público de la aplicación (`https://portal.midominio.co`), para las URL
 * absolutas que se envían a terceros, como el `redirect-url` de Wompi. Sale de
 * la configuración, nunca del encabezado `Host` de la petición.
 */
export function getAppUrl(): string {
  if (cached) return cached;
  const parsed = appUrlSchema.safeParse(process.env.APP_URL);
  if (!parsed.success) throw new Error("Configuración incompleta o inválida: APP_URL.");
  cached = parsed.data;
  return cached;
}
