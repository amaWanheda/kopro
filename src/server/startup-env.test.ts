import { describe, expect, it } from "vitest";

import { TEST_DIAN_ENV, testSigningCertificate } from "@/test/invoicing-fixture";

import { StartupConfigError, validateStartupEnv } from "./startup-env";

const PII = { PII_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64") };
/** Llaves FICTICIAS de Inngest. */
const INNGEST = { INNGEST_EVENT_KEY: "evt-prueba-0123456789abcdef", INNGEST_SIGNING_KEY: "signkey-prod-0123456789abcdef" };

const problems = (env: Record<string, string | undefined>) => {
  try {
    validateStartupEnv(env);
    return [];
  } catch (error) {
    if (!(error instanceof StartupConfigError)) throw error;
    return error.variables;
  }
};

describe("validateStartupEnv", () => {
  it("en producción (NODE_ENV) exige PII_ENCRYPTION_KEY; en desarrollo no", () => {
    expect(problems({ NODE_ENV: "production" })).toEqual(["PII_ENCRYPTION_KEY"]);
    expect(problems({ NODE_ENV: "production", PII_ENCRYPTION_KEY: "corta" })).toEqual(["PII_ENCRYPTION_KEY"]);
    expect(problems({ NODE_ENV: "production", ...PII })).toEqual([]);
    expect(problems({ NODE_ENV: "development" })).toEqual([]);
  });

  it("la app de pruebas (NODE_ENV=production, habilitación o sin DIAN) arranca sin las variables DIAN", () => {
    expect(problems({ NODE_ENV: "production", ...PII, DIAN_ENVIRONMENT: "habilitacion" })).toEqual([]);
    expect(problems({ NODE_ENV: "production", ...PII, DIAN_ENVIRONMENT: "" })).toEqual([]);
  });

  it("con DIAN_ENVIRONMENT=produccion exige las variables DIAN y un certificado que abra", () => {
    expect(problems({ NODE_ENV: "production", ...PII, DIAN_ENVIRONMENT: "produccion" })).toEqual([
      "DIAN_SOFTWARE_ID",
      "DIAN_SOFTWARE_PIN",
      "DIAN_TECHNICAL_KEY",
      "INNGEST_EVENT_KEY",
      "INNGEST_SIGNING_KEY",
    ]);
    const base = {
      ...TEST_DIAN_ENV,
      DIAN_ENVIRONMENT: "produccion",
      DIAN_TECHNICAL_KEY: "fc8eac422eba16e22ffd8c6f94b3f40a6e38162c",
      NODE_ENV: "production",
      ...PII,
      ...INNGEST,
    };
    expect(problems(base)).toEqual(["DIAN_CERT_P12_BASE64", "DIAN_CERT_PASSWORD"]);
    const cert = testSigningCertificate();
    expect(problems({ ...base, DIAN_CERT_P12_BASE64: cert.p12Base64, DIAN_CERT_PASSWORD: "otra" })).toEqual([
      "DIAN_CERT_P12_BASE64",
      "DIAN_CERT_PASSWORD",
    ]);
    expect(problems({ ...base, DIAN_CERT_P12_BASE64: cert.p12Base64, DIAN_CERT_PASSWORD: cert.password })).toEqual([]);
  });

  it("sin INNGEST_* la app arranca, salvo con DIAN_ENVIRONMENT=produccion", () => {
    expect(problems({ NODE_ENV: "production", ...PII })).toEqual([]);
    expect(problems({ NODE_ENV: "production", ...PII, DIAN_ENVIRONMENT: "habilitacion" })).toEqual([]);
    expect(problems({ NODE_ENV: "development" })).toEqual([]);
    const cert = testSigningCertificate();
    const dian = {
      ...TEST_DIAN_ENV,
      DIAN_ENVIRONMENT: "produccion",
      DIAN_TECHNICAL_KEY: "fc8eac422eba16e22ffd8c6f94b3f40a6e38162c",
      DIAN_CERT_P12_BASE64: cert.p12Base64,
      DIAN_CERT_PASSWORD: cert.password,
      ...PII,
    };
    // También en un proceso de desarrollo: producción DIAN exige la automatización.
    for (const NODE_ENV of ["production", "development"]) {
      expect(problems({ ...dian, NODE_ENV })).toEqual(["INNGEST_EVENT_KEY", "INNGEST_SIGNING_KEY"]);
      expect(problems({ ...dian, NODE_ENV, ...INNGEST, INNGEST_SIGNING_KEY: "no-es-llave" })).toEqual(["INNGEST_SIGNING_KEY"]);
      expect(problems({ ...dian, NODE_ENV, ...INNGEST })).toEqual([]);
    }
  });

  it("el error nombra las variables, nunca los valores", () => {
    const key = "x".repeat(10);
    expect(() => validateStartupEnv({ NODE_ENV: "production", PII_ENCRYPTION_KEY: key })).toThrow(
      "La app no arranca: faltan o no son válidas PII_ENCRYPTION_KEY.",
    );
  });
});
