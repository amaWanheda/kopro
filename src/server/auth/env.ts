import "server-only";

import { z } from "zod";

/**
 * Variables de entorno del ingreso, validadas con Zod al primer uso.
 * Nunca se imprimen: si falta alguna, el error solo dice cuál.
 */
const authEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(1),
  /** Clave secreta (service role). Solo servidor. */
  SUPABASE_SECRET_KEY: z.string().min(1),
  /**
   * Secreto del HMAC de la cédula. Debe ser estable: si cambia, hay que
   * recalcular `residents.document_hash` de todos los residentes.
   */
  DOCUMENT_HMAC_SECRET: z.string().min(32),
  /** Secreto del HMAC de los códigos OTP. Se puede rotar. */
  OTP_HMAC_SECRET: z.string().min(32),
  /**
   * Dominio de los correos internos de los usuarios de Supabase Auth de los
   * residentes (p. ej. `residentes.midominio.co`). Nunca se envía correo ahí:
   * solo identifica al usuario. Usa un dominio que controles.
   */
  RESIDENT_AUTH_EMAIL_DOMAIN: z
    .string()
    .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, "Dominio inválido"),
});

export type AuthEnv = z.infer<typeof authEnvSchema>;

let cached: AuthEnv | null = null;

export function getAuthEnv(): AuthEnv {
  if (cached) return cached;
  const parsed = authEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const keys = [...new Set(parsed.error.issues.map((i) => i.path.join(".")))].join(", ");
    throw new Error(`Configuración de ingreso incompleta o inválida: ${keys}.`);
  }
  cached = parsed.data;
  return cached;
}
