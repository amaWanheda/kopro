import "server-only";

import { z } from "zod";

/**
 * Variables de Inngest (tareas en segundo plano), validadas con Zod solo aquí.
 * Son secretas: ni sus valores ni partes de ellos salen en logs ni errores.
 *
 * - Desarrollo (NODE_ENV distinto de production y de test, también los scripts
 *   con tsx): Inngest Dev Server local, sin llaves.
 * - NODE_ENV=production: Inngest Cloud con INNGEST_EVENT_KEY e INNGEST_SIGNING_KEY.
 *   Si faltan o no son válidas, la automatización queda desactivada (no se
 *   envían eventos), salvo con DIAN_ENVIRONMENT=produccion, donde la app no
 *   arranca sin ellas (`startup-env.ts`).
 * - NODE_ENV=test (Vitest): desactivada, salvo que se pasen las llaves.
 */

export type JobsConfig =
  | { enabled: true; mode: "dev" }
  | { enabled: true; mode: "cloud"; eventKey: string; signingKey: string }
  | { enabled: false; problems: JobsEnvName[] };

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), schema.optional());

const envSchema = z.object({
  INNGEST_EVENT_KEY: optional(z.string().regex(/^\S{16,256}$/)),
  // Las llaves de firma de Inngest empiezan por `signkey-` (p. ej. signkey-prod-…).
  INNGEST_SIGNING_KEY: optional(z.string().regex(/^signkey-[A-Za-z0-9-]+$/)),
});

export type JobsEnvName = keyof z.infer<typeof envSchema>;

/** Lee la configuración de Inngest. Nunca lanza: si falta algo, devuelve qué variables (solo nombres). */
export function loadJobsConfig(env: Record<string, string | undefined> = process.env): JobsConfig {
  const mode = env.NODE_ENV === "production" || env.NODE_ENV === "test" ? "cloud" : "dev";
  if (mode === "dev") return { enabled: true, mode };

  // Cada variable por separado: una inválida no hace pasar por ausente a la otra.
  const eventKey = envSchema.shape.INNGEST_EVENT_KEY.safeParse(env.INNGEST_EVENT_KEY);
  const signingKey = envSchema.shape.INNGEST_SIGNING_KEY.safeParse(env.INNGEST_SIGNING_KEY);
  const problems: JobsEnvName[] = [];
  if (!eventKey.success || !eventKey.data) problems.push("INNGEST_EVENT_KEY");
  if (!signingKey.success || !signingKey.data) problems.push("INNGEST_SIGNING_KEY");
  if (!eventKey.data || !signingKey.data) return { enabled: false, problems };
  return { enabled: true, mode: "cloud", eventKey: eventKey.data, signingKey: signingKey.data };
}

let cached: JobsConfig | null = null;

/**
 * Configuración del proceso, leída una vez. Si la automatización queda
 * desactivada lo registra una sola vez en el log (solo nombres de variables), sin error.
 */
export function getJobsConfig(): JobsConfig {
  if (cached) return cached;
  cached = loadJobsConfig();
  if (!cached.enabled) {
    console.warn(
      `[tareas] automatización de la facturación desactivada: faltan o no son válidas ${cached.problems.join(", ")}. ` +
        "Las solicitudes de factura quedan pendientes.",
    );
  }
  return cached;
}
