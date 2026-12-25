import "server-only";

import { loadPiiKeyring, PiiConfigError } from "./crypto/pii";
import { DianConfigError, loadDianConfig } from "./invoicing/dian-env";
import { InvoicingError } from "./invoicing/errors";
import { loadSigningCredentials } from "./invoicing/ubl/xades";
import { loadJobsConfig } from "./jobs/env";

/** La app no puede arrancar: el mensaje solo nombra variables, nunca valores. */
export class StartupConfigError extends Error {
  constructor(readonly variables: string[]) {
    super(`La app no arranca: faltan o no son válidas ${variables.join(", ")}.`);
    this.name = "StartupConfigError";
  }
}

/**
 * Validación al arrancar (`instrumentation.ts`):
 * - Con `NODE_ENV=production`, sin `PII_ENCRYPTION_KEY` válida la app no arranca.
 * - Las variables DIAN se exigen solo con `DIAN_ENVIRONMENT=produccion`, incluido
 *   el certificado (que debe abrir con su contraseña). En cualquier otro caso
 *   (desarrollo, la app de pruebas en Vercel) arranca sin ellas: solo fallan,
 *   con un error claro, la firma y el envío.
 * - Con `DIAN_ENVIRONMENT=produccion` también se exigen INNGEST_EVENT_KEY e
 *   INNGEST_SIGNING_KEY (la facturación automática). En cualquier otro caso, si
 *   faltan, la automatización queda desactivada sin impedir el arranque.
 */
export function validateStartupEnv(env: Record<string, string | undefined> = process.env): void {
  const problems: string[] = [];
  if (env.NODE_ENV === "production") {
    try {
      loadPiiKeyring(env);
    } catch (error) {
      if (!(error instanceof PiiConfigError)) throw error;
      problems.push("PII_ENCRYPTION_KEY");
    }
  }
  if (env.DIAN_ENVIRONMENT?.trim() === "produccion") {
    try {
      const certificate = loadDianConfig(env).certificate;
      if (!certificate) problems.push("DIAN_CERT_P12_BASE64", "DIAN_CERT_PASSWORD");
      else loadSigningCredentials(certificate.p12Base64, certificate.password);
    } catch (error) {
      if (error instanceof DianConfigError) problems.push(...error.variables);
      else if (error instanceof InvoicingError) problems.push("DIAN_CERT_P12_BASE64", "DIAN_CERT_PASSWORD");
      else throw error;
    }
    const jobs = loadJobsConfig({ ...env, NODE_ENV: "production" });
    if (!jobs.enabled) problems.push(...jobs.problems);
  }
  if (problems.length > 0) throw new StartupConfigError([...new Set(problems)]);
}
