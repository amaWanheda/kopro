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
  /**
   * Dominio de los correos internos de los usuarios de Supabase Auth de los
   * residentes (p. ej. `residentes.midominio.co`). Nunca se envía correo ahí:
   * solo identifica al usuario. Usa un dominio que controles.
   */
  RESIDENT_AUTH_EMAIL_DOMAIN: z
    .string()
    .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, "Dominio inválido"),
  /** Ventana, en minutos, en la que se cuentan los intentos fallidos de ingreso. */
  LOGIN_ATTEMPT_WINDOW_MINUTES: z.coerce.number().int().min(1).default(15),
  /** Máximo de fallos por IP en la ventana (una IP puede ser de varias personas). */
  LOGIN_MAX_FAILURES_PER_IP: z.coerce.number().int().min(1).default(20),
  /** Máximo de fallos por lote o por usuario de la administración en la ventana. */
  LOGIN_MAX_FAILURES_PER_TARGET: z.coerce.number().int().min(1).default(5),
});

export type AuthEnv = z.infer<typeof authEnvSchema>;

/**
 * Falta o es inválida una variable de entorno. El mensaje solo lleva nombres de
 * variables, nunca valores, así que se puede registrar.
 */
export class ConfigError extends Error {
  constructor(keys: string) {
    super(`Configuración incompleta o inválida: ${keys}.`);
    this.name = "ConfigError";
  }
}

let cached: AuthEnv | null = null;

export function getAuthEnv(): AuthEnv {
  if (cached) return cached;
  const parsed = authEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const keys = [...new Set(parsed.error.issues.map((i) => i.path.join(".")))].join(", ");
    throw new ConfigError(keys);
  }
  cached = parsed.data;
  return cached;
}

const passwordRedirectSchema = z.object({
  /**
   * URL absoluta de `/restablecer/confirmar`, a la que llevan los enlaces de
   * invitación y de restablecimiento. Debe estar en la lista de URL de
   * redirección permitidas de Supabase Auth.
   */
  STAFF_PASSWORD_REDIRECT_URL: z
    .url()
    .refine((v) => URL.canParse(v) && new URL(v).pathname === "/restablecer/confirmar", {
      message: "Debe terminar en /restablecer/confirmar",
    }),
});

/** Solo la exigen los envíos de enlaces: si falta, el ingreso sigue funcionando. */
export function getStaffPasswordRedirectUrl(): string {
  const parsed = passwordRedirectSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new ConfigError("STAFF_PASSWORD_REDIRECT_URL");
  }
  return parsed.data.STAFF_PASSWORD_REDIRECT_URL;
}
