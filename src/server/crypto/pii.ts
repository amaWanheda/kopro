import "server-only";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import { z } from "zod";

/**
 * Cifrado de datos personales (Ley 1581) con AES-256-GCM. Cada valor lleva su
 * propio IV aleatorio de 12 bytes y la versión de la llave con la que se cifró:
 * `v1.<iv>.<tag>.<cifrado>` (base64url). El contexto (p. ej. el residente al que
 * pertenece) va como dato autenticado: un valor copiado a otra fila no se descifra.
 *
 * Ni el valor en claro ni la llave aparecen en los errores.
 */

/** Versión de la llave vigente. Al rotarla se añade otra variable y se sube este número. */
export const PII_KEY_VERSION = 1;

const IV_BYTES = 12;
const TAG_BYTES = 16;

const piiEnvSchema = z.object({
  /** 32 bytes en base64. Genera una con: openssl rand -base64 32 */
  PII_ENCRYPTION_KEY: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, "No es base64.")
    .transform((value) => Buffer.from(value, "base64"))
    .refine((key) => key.length === 32, "Debe tener 32 bytes."),
});

/** Falta la llave o no es válida. Solo nombra la variable, nunca su valor. */
export class PiiConfigError extends Error {
  constructor() {
    super("Configuración incompleta o inválida: PII_ENCRYPTION_KEY.");
    this.name = "PiiConfigError";
  }
}

/** El valor cifrado no se pudo abrir (llave, contexto o dato alterado). Sin el valor. */
export class PiiDecryptError extends Error {
  constructor() {
    super("No se pudo descifrar el dato personal.");
    this.name = "PiiDecryptError";
  }
}

export type PiiKeyring = ReadonlyMap<number, Buffer>;

/** Llaves por versión, leídas de las variables de entorno en cada uso (sin caché: las pruebas las cambian). */
export function loadPiiKeyring(env: Record<string, string | undefined> = process.env): PiiKeyring {
  const parsed = piiEnvSchema.safeParse(env);
  if (!parsed.success) throw new PiiConfigError();
  return new Map([[PII_KEY_VERSION, parsed.data.PII_ENCRYPTION_KEY]]);
}

export function encryptPii(plaintext: string, context: string, keyring: PiiKeyring = loadPiiKeyring()): string {
  const key = keyring.get(PII_KEY_VERSION);
  if (!key) throw new PiiConfigError();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(context, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [`v${PII_KEY_VERSION}`, iv, cipher.getAuthTag(), ciphertext]
    .map((part) => (typeof part === "string" ? part : part.toString("base64url")))
    .join(".");
}

const SEALED = /^v(\d+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]*)$/;

export function decryptPii(sealed: string, context: string, keyring: PiiKeyring = loadPiiKeyring()): string {
  const match = SEALED.exec(sealed);
  const key = match ? keyring.get(Number(match[1])) : undefined;
  if (!match || !key) throw new PiiDecryptError();
  const iv = Buffer.from(match[2] ?? "", "base64url");
  const tag = Buffer.from(match[3] ?? "", "base64url");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new PiiDecryptError();
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(context, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(match[4] ?? "", "base64url")), decipher.final()]).toString("utf8");
  } catch {
    // El error de OpenSSL no lleva el dato, pero se reemplaza para no depender de eso.
    throw new PiiDecryptError();
  }
}

/** Contexto de la cédula de un residente: el valor solo se abre para esa fila. */
const residentDocumentContext = (projectId: string, residentId: string) => `residents.document:${projectId}:${residentId}`;

/**
 * Cédula cifrada para `residents.document_encrypted`. Se guarda al crear o
 * importar residentes, al cambiarles la cédula y en su primer ingreso al portal.
 */
export function sealResidentDocument(
  resident: { projectId: string; residentId: string },
  cedula: string,
  keyring?: PiiKeyring,
): string {
  return encryptPii(cedula, residentDocumentContext(resident.projectId, resident.residentId), keyring);
}

/**
 * Descifra la cédula de un residente. SOLO la usa el código de facturación
 * (regla de ESLint `no-restricted-imports`), que registra cada uso en
 * `audit_log` sin el valor.
 */
export function openResidentDocument(
  resident: { projectId: string; residentId: string },
  sealed: string,
  keyring?: PiiKeyring,
): string {
  return decryptPii(sealed, residentDocumentContext(resident.projectId, resident.residentId), keyring);
}

/**
 * Como `sealResidentDocument`, pero sin llave configurada devuelve null en vez
 * de fallar: guardar la cédula cifrada nunca bloquea importar, editar ni
 * ingresar. La factura de ese residente fallará después con su alerta.
 */
export function trySealResidentDocument(
  resident: { projectId: string; residentId: string },
  cedula: string,
  keyring?: PiiKeyring,
): string | null {
  try {
    return sealResidentDocument(resident, cedula, keyring);
  } catch (error) {
    if (!(error instanceof PiiConfigError)) throw error;
    // Solo el nombre de la variable, nunca la cédula ni la llave.
    console.error(`[pii] no se guardó la cédula cifrada: ${error.message}`);
    return null;
  }
}
