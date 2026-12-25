import "server-only";

import { inspect } from "node:util";

import { z } from "zod";

/**
 * Variables de entorno de la facturación electrónica DIAN, validadas con Zod en
 * este único módulo. Todas son secretas o propias del cliente: ni sus valores ni
 * partes de ellos aparecen en logs ni en errores. Los errores nombran solo la
 * variable; el objeto resultante se oculta al serializarlo o inspeccionarlo.
 *
 * En habilitación se usa `DIAN_TEST_TECHNICAL_KEY`; en producción, `DIAN_TECHNICAL_KEY`.
 * `DIAN_TEST_SET_ID` y el certificado se exigen en la Fase 2 (firma y envío):
 * hoy solo se valida su forma si están.
 */

export const DIAN_ENVIRONMENTS = ["habilitacion", "produccion"] as const;
export type DianEnvironment = (typeof DIAN_ENVIRONMENTS)[number];

/**
 * Método de envío en habilitación: `set` (set de pruebas, `SendTestSetAsync`,
 * exige `DIAN_TEST_SET_ID`) o `sync` (`SendBillSync`, que el anexo 1.9, 7.10,
 * también ofrece en habilitación; útil con el set ya superado). Por defecto `sync`.
 * En producción no aplica: siempre `SendBillSync`.
 */
export const DIAN_HABILITACION_METHODS = ["set", "sync"] as const;
export type DianHabilitacionMethod = (typeof DIAN_HABILITACION_METHODS)[number];

/** Ambiente en el XML (`ProfileExecutionID`, `cbc:UUID@schemeID`, `TipoAmbiente` del CUFE): 1 producción, 2 pruebas. */
export type DianAmbientCode = "1" | "2";

/** Una variable vacía (como en `.env.example`) cuenta como ausente. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), schema.optional());

const hexKey = z.string().regex(/^[0-9a-fA-F]{32,128}$/);
const envSchema = z.object({
  DIAN_ENVIRONMENT: optional(z.enum(DIAN_ENVIRONMENTS)),
  DIAN_SOFTWARE_ID: optional(z.uuid()),
  DIAN_SOFTWARE_PIN: optional(z.string().regex(/^\S{1,64}$/)),
  DIAN_TEST_SET_ID: optional(z.uuid()),
  DIAN_HABILITACION_METHOD: optional(z.enum(DIAN_HABILITACION_METHODS)),
  DIAN_TEST_TECHNICAL_KEY: optional(hexKey),
  DIAN_TECHNICAL_KEY: optional(hexKey),
  DIAN_CERT_P12_BASE64: optional(z.string().regex(/^[A-Za-z0-9+/\r\n]+={0,2}\s*$/)),
  DIAN_CERT_PASSWORD: optional(z.string().min(1)),
});

type EnvName = keyof z.infer<typeof envSchema>;

/** Error de configuración: el mensaje lleva solo nombres de variables, nunca valores. */
export class DianConfigError extends Error {
  constructor(
    readonly variables: EnvName[],
    readonly reason: "faltan" | "no son válidas",
  ) {
    super(`Configuración DIAN incompleta: ${reason} ${variables.join(", ")}.`);
    this.name = "DianConfigError";
  }
}

const REDACTED = "[DianConfig: oculto]";

/** Configuración DIAN validada. Los secretos no salen en `JSON.stringify` ni en `console.log`. */
export class DianConfig {
  readonly #softwarePin: string;
  readonly #technicalKey: string;
  readonly #certificate: { p12Base64: string; password: string } | null;

  constructor(
    readonly environment: DianEnvironment,
    readonly softwareId: string,
    softwarePin: string,
    technicalKey: string,
    readonly testSetId: string | null,
    certificate: { p12Base64: string; password: string } | null,
    readonly habilitacionMethod: DianHabilitacionMethod = "sync",
  ) {
    this.#softwarePin = softwarePin;
    this.#technicalKey = technicalKey;
    this.#certificate = certificate;
  }

  get ambientCode(): DianAmbientCode {
    return this.environment === "produccion" ? "1" : "2";
  }

  get softwarePin(): string {
    return this.#softwarePin;
  }

  /** Clave técnica del ambiente en uso. */
  get technicalKey(): string {
    return this.#technicalKey;
  }

  get certificate(): { p12Base64: string; password: string } | null {
    return this.#certificate;
  }

  toJSON(): string {
    return REDACTED;
  }

  toString(): string {
    return REDACTED;
  }

  [inspect.custom](): string {
    return REDACTED;
  }
}

/**
 * Lee y valida las variables DIAN. Falla con `DianConfigError` (solo nombres)
 * si falta o no es válida alguna de las que el XML necesita: ambiente, software,
 * PIN y la clave técnica del ambiente.
 */
export function loadDianConfig(env: Record<string, string | undefined> = process.env): DianConfig {
  const parsed = envSchema.safeParse({
    DIAN_ENVIRONMENT: env.DIAN_ENVIRONMENT,
    DIAN_SOFTWARE_ID: env.DIAN_SOFTWARE_ID,
    DIAN_SOFTWARE_PIN: env.DIAN_SOFTWARE_PIN,
    DIAN_TEST_SET_ID: env.DIAN_TEST_SET_ID,
    DIAN_HABILITACION_METHOD: env.DIAN_HABILITACION_METHOD,
    DIAN_TEST_TECHNICAL_KEY: env.DIAN_TEST_TECHNICAL_KEY,
    DIAN_TECHNICAL_KEY: env.DIAN_TECHNICAL_KEY,
    DIAN_CERT_P12_BASE64: env.DIAN_CERT_P12_BASE64,
    DIAN_CERT_PASSWORD: env.DIAN_CERT_PASSWORD,
  });
  if (!parsed.success) {
    // Solo el nombre de la variable: los mensajes de Zod podrían describir el valor recibido.
    const names = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0]) as EnvName))];
    throw new DianConfigError(names, "no son válidas");
  }
  const v = parsed.data;
  const keyName: EnvName = v.DIAN_ENVIRONMENT === "produccion" ? "DIAN_TECHNICAL_KEY" : "DIAN_TEST_TECHNICAL_KEY";
  const missing: EnvName[] = [];
  if (!v.DIAN_ENVIRONMENT) missing.push("DIAN_ENVIRONMENT");
  if (!v.DIAN_SOFTWARE_ID) missing.push("DIAN_SOFTWARE_ID");
  if (!v.DIAN_SOFTWARE_PIN) missing.push("DIAN_SOFTWARE_PIN");
  if (!v[keyName]) missing.push(keyName);
  if (Boolean(v.DIAN_CERT_P12_BASE64) !== Boolean(v.DIAN_CERT_PASSWORD)) {
    missing.push(v.DIAN_CERT_P12_BASE64 ? "DIAN_CERT_PASSWORD" : "DIAN_CERT_P12_BASE64");
  }
  if (missing.length > 0 || !v.DIAN_ENVIRONMENT || !v.DIAN_SOFTWARE_ID || !v.DIAN_SOFTWARE_PIN) {
    throw new DianConfigError(missing, "faltan");
  }
  return new DianConfig(
    v.DIAN_ENVIRONMENT,
    v.DIAN_SOFTWARE_ID,
    v.DIAN_SOFTWARE_PIN,
    v[keyName] ?? "",
    v.DIAN_TEST_SET_ID ?? null,
    v.DIAN_CERT_P12_BASE64 && v.DIAN_CERT_PASSWORD
      ? { p12Base64: v.DIAN_CERT_P12_BASE64, password: v.DIAN_CERT_PASSWORD }
      : null,
    v.DIAN_HABILITACION_METHOD ?? "sync",
  );
}

/**
 * ¿Está configurada la facturación electrónica en este entorno? Sí, si las
 * variables DIAN que se exigen para firmar y enviar están (incluido el
 * certificado y, en habilitación con el método `set`, el set de pruebas). Si falta alguna (caso
 * normal de la app de pruebas en Vercel), las solicitudes de factura se quedan
 * pendientes sin intentos ni alertas. Una variable presente pero inválida sí
 * cuenta como configurada: es un fallo real, que se alerta al intentar facturar.
 */
export function isDianConfigured(env: Record<string, string | undefined> = process.env): boolean {
  let config: DianConfig;
  try {
    config = loadDianConfig(env);
  } catch (error) {
    if (error instanceof DianConfigError && error.reason === "faltan") return false;
    if (error instanceof DianConfigError) return true;
    throw error;
  }
  if (!config.certificate) return false;
  return config.environment === "produccion" || config.habilitacionMethod === "sync" || config.testSetId !== null;
}
