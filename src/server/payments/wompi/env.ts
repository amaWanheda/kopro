import "server-only";

import { z } from "zod";

/**
 * URL base de la API de Wompi por ambiente. Los endpoints son los mismos; solo
 * cambia la base (https://docs.wompi.co/docs/colombia/ambientes-y-llaves/).
 */
export const WOMPI_API_BASE_URLS = {
  sandbox: "https://sandbox.wompi.co/v1",
  production: "https://production.wompi.co/v1",
} as const;

export type WompiEnvironment = keyof typeof WOMPI_API_BASE_URLS;

/** Prefijos documentados de cada llave por ambiente, para no mezclar sandbox y producción. */
const KEY_PREFIXES = {
  sandbox: {
    NEXT_PUBLIC_WOMPI_PUBLIC_KEY: "pub_test_",
    WOMPI_PRIVATE_KEY: "prv_test_",
    WOMPI_INTEGRITY_SECRET: "test_integrity_",
    WOMPI_EVENTS_SECRET: "test_events_",
  },
  production: {
    NEXT_PUBLIC_WOMPI_PUBLIC_KEY: "pub_prod_",
    WOMPI_PRIVATE_KEY: "prv_prod_",
    WOMPI_INTEGRITY_SECRET: "prod_integrity_",
    WOMPI_EVENTS_SECRET: "prod_events_",
  },
} as const satisfies Record<WompiEnvironment, Record<string, string>>;

type KeyName = keyof (typeof KEY_PREFIXES)["sandbox"];

const key = z.string().trim().min(1);

export const wompiEnvSchema = z
  .object({
    WOMPI_ENV: z.enum(["sandbox", "production"]),
    /** Llave pública: la usa el checkout en el navegador. */
    NEXT_PUBLIC_WOMPI_PUBLIC_KEY: key,
    /** Llave privada: solo servidor (consultar transacciones). */
    WOMPI_PRIVATE_KEY: key,
    /** Secreto de integridad: firma la referencia y el monto del checkout. Solo servidor. */
    WOMPI_INTEGRITY_SECRET: key,
    /** Secreto de eventos: verifica la firma de los webhooks. Solo servidor. */
    WOMPI_EVENTS_SECRET: key,
    /**
     * Opcional y solo en sandbox: otra URL de la API (el Wompi simulado de las
     * pruebas e2e). En producción se rechaza: siempre es la URL oficial.
     */
    WOMPI_API_BASE_URL: z.url({ protocol: /^https?$/ }).optional(),
  })
  .superRefine((env, ctx) => {
    if (env.WOMPI_API_BASE_URL && env.WOMPI_ENV !== "sandbox") {
      ctx.addIssue({ code: "custom", path: ["WOMPI_API_BASE_URL"], message: "Solo se admite en sandbox" });
    }
    const prefixes = KEY_PREFIXES[env.WOMPI_ENV];
    for (const name of Object.keys(prefixes) as KeyName[]) {
      if (!env[name].startsWith(prefixes[name])) {
        // Sin el valor: solo el nombre de la variable.
        ctx.addIssue({ code: "custom", path: [name], message: `No es una llave de ${env.WOMPI_ENV}` });
      }
    }
  })
  .transform((env) => ({
    environment: env.WOMPI_ENV,
    apiBaseUrl: (env.WOMPI_API_BASE_URL ?? WOMPI_API_BASE_URLS[env.WOMPI_ENV]).replace(/\/+$/, ""),
    publicKey: env.NEXT_PUBLIC_WOMPI_PUBLIC_KEY,
    privateKey: env.WOMPI_PRIVATE_KEY,
    integritySecret: env.WOMPI_INTEGRITY_SECRET,
    eventsSecret: env.WOMPI_EVENTS_SECRET,
  }));

export type WompiEnv = z.output<typeof wompiEnvSchema>;

/**
 * Valida las variables de Wompi. Nunca imprime valores: si algo falla, el error
 * solo dice qué variables revisar.
 */
export function parseWompiEnv(source: Record<string, string | undefined>): WompiEnv {
  // Una variable vacía en `.env` cuenta como no puesta.
  const values = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ""));
  const parsed = wompiEnvSchema.safeParse(values);
  if (!parsed.success) {
    const keys = [...new Set(parsed.error.issues.map((i) => i.path.join(".")))].join(", ");
    throw new Error(`Configuración de Wompi incompleta o inválida: ${keys}.`);
  }
  return parsed.data;
}

let cached: WompiEnv | null = null;

/** Variables de Wompi del proceso, validadas al primer uso. */
export function getWompiEnv(): WompiEnv {
  cached ??= parseWompiEnv(process.env);
  return cached;
}
