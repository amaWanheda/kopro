import "server-only";

import { createHash, timingSafeEqual } from "node:crypto";

import { z } from "zod";

/**
 * Eventos de Wompi (https://docs.wompi.co/docs/colombia/eventos/). Solo se
 * validan los campos que usamos; el resto (correo del pagador, etc.) se
 * descarta (Ley 1581).
 */
export const wompiEventSchema = z.object({
  event: z.string().min(1).max(100),
  /** Objeto con los datos del evento; las rutas de `signature.properties` son relativas a él. */
  data: z.record(z.string(), z.unknown()),
  /** `test` (Sandbox) o `prod` (Producción). */
  environment: z.string().max(20).optional(),
  signature: z.object({
    properties: z.array(z.string().regex(/^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/)).min(1).max(20),
    checksum: z.string().regex(/^[0-9A-Fa-f]{64}$/),
  }),
  /** UNIX en segundos. Entra en la firma. */
  timestamp: z.number().int().positive(),
  sent_at: z.string().max(40).optional(),
});

export type WompiEvent = z.infer<typeof wompiEventSchema>;

/** Lo que usamos de `data.transaction` en `transaction.updated`. La API manda; esto solo orienta. */
export const transactionEventDataSchema = z.object({
  transaction: z.object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
    reference: z.string().min(1).max(255).optional(),
    status: z.string().max(20).optional(),
  }),
});

/** Valor de `data.<ruta>` como texto, o null si no existe o no es un valor simple. */
function propertyValue(data: Record<string, unknown>, path: string): string | null {
  let current: unknown = data;
  for (const key of path.split(".")) {
    if (typeof current !== "object" || current === null || !Object.hasOwn(current, key)) return null;
    current = (current as Record<string, unknown>)[key];
  }
  if (typeof current === "string") return current;
  if (typeof current === "number" || typeof current === "boolean") return String(current);
  return null;
}

/**
 * Verifica la firma de un evento: SHA-256 de los valores de
 * `signature.properties` (en ese orden, rutas dentro de `data`), luego
 * `timestamp` y luego el secreto de eventos. Wompi publica el checksum en
 * mayúsculas; se compara sin importar mayúsculas y en tiempo constante. Si
 * llega el encabezado `X-Event-Checksum`, también debe coincidir.
 */
export function verifyEventChecksum(event: WompiEvent, eventsSecret: string, headerChecksum?: string | null): boolean {
  if (!eventsSecret) return false;
  const values = event.signature.properties.map((p) => propertyValue(event.data, p));
  if (values.some((v) => v === null)) return false;
  const expected = createHash("sha256")
    .update(`${values.join("")}${event.timestamp}${eventsSecret}`, "utf8")
    .digest();
  const matches = (checksum: string) => {
    if (!/^[0-9A-Fa-f]{64}$/.test(checksum)) return false;
    return timingSafeEqual(Buffer.from(checksum, "hex"), expected);
  };
  if (!matches(event.signature.checksum)) return false;
  return headerChecksum == null || matches(headerChecksum);
}
