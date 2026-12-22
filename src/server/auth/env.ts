import "server-only";

import { z } from "zod";

/**
 * Variables de entorno del ingreso, validadas con Zod al primer uso.
 * Nunca se imprimen: si falta alguna, el error solo dice cuál.
 */
const authEnvSchema = z.object({
  /**
   * Secreto del HMAC de la cédula. Debe ser estable: si cambia, hay que
   * recalcular `residents.document_hash` de todos los residentes.
   */
  DOCUMENT_HMAC_SECRET: z.string().min(32),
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

/** Límites de intentos de ingreso: los usan el portal y el panel. */
const loginAttemptEnvSchema = authEnvSchema.pick({
  DOCUMENT_HMAC_SECRET: true,
  LOGIN_ATTEMPT_WINDOW_MINUTES: true,
  LOGIN_MAX_FAILURES_PER_IP: true,
  LOGIN_MAX_FAILURES_PER_TARGET: true,
});

export type LoginAttemptEnv = z.infer<typeof loginAttemptEnvSchema>;

function parseEnv<T extends z.ZodType>(schema: T): z.infer<T> {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const keys = [...new Set(parsed.error.issues.map((i) => i.path.join(".")))].join(", ");
    throw new ConfigError(keys);
  }
  return parsed.data;
}

export function getLoginAttemptEnv(): LoginAttemptEnv {
  return parseEnv(loginAttemptEnvSchema);
}

/** Ingreso de la administración con Better Auth. Sin caché: el proxy y las pruebas la leen en cada uso. */
const staffAuthEnvSchema = z.object({
  /** Firma las cookies de sesión de Better Auth. Genera uno con: openssl rand -base64 32 */
  BETTER_AUTH_SECRET: z.string().min(32),
  /** Origen público de la app: base de Better Auth y de los enlaces de los correos. */
  APP_URL: z.url({ protocol: /^https?$/ }).transform((url) => new URL(url).origin),
  /** Minutos sin actividad tras los que vence la sesión del panel. */
  STAFF_SESSION_IDLE_MINUTES: z.coerce.number().int().min(2).max(10_080).default(480),
  /** Vigencia del enlace de invitación, en horas. */
  STAFF_INVITATION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(72),
  /** Vigencia del enlace para restablecer la contraseña, en minutos. */
  STAFF_RESET_TTL_MINUTES: z.coerce.number().int().min(5).max(1440).default(60),
});

export type StaffAuthEnv = z.infer<typeof staffAuthEnvSchema>;

export function getStaffAuthEnv(): StaffAuthEnv {
  return parseEnv(staffAuthEnvSchema);
}

/** Sesión del portal del residente. Sin caché, como la de la administración. */
const residentSessionEnvSchema = z.object({
  /** Vigencia máxima de la sesión del residente, en horas, aunque tenga actividad. */
  RESIDENT_SESSION_MAX_HOURS: z.coerce.number().int().min(1).max(8_760).default(168),
  /** Minutos sin actividad tras los que vence la sesión del residente. */
  RESIDENT_SESSION_IDLE_MINUTES: z.coerce.number().int().min(2).max(43_200).default(480),
});

export type ResidentSessionEnv = z.infer<typeof residentSessionEnvSchema>;

export function getResidentSessionEnv(): ResidentSessionEnv {
  return parseEnv(residentSessionEnvSchema);
}

/**
 * Cabecera de la que se toma la IP del cliente (p. ej. `x-forwarded-for` en
 * Vercel, `x-real-ip` detrás de un nginx propio). Vacía: no se confía en
 * ninguna cabecera y todas las peticiones cuentan como la misma IP.
 */
const clientIpEnvSchema = z.object({
  TRUSTED_IP_HEADER: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]*$/, "Nombre de cabecera inválido")
    .default(""),
});

export function getTrustedIpHeader(): string {
  return parseEnv(clientIpEnvSchema).TRUSTED_IP_HEADER;
}
