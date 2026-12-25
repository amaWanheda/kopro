import { inspect } from "node:util";

import { describe, expect, it } from "vitest";

import { DianConfigError, isDianConfigured, loadDianConfig } from "./dian-env";

const SECRETS = {
  pin: "PIN-SECRETO-7731",
  testKey: "fc8eac422eba16e22ffd8c6f94b3f40a6e38162c",
  prodKey: "abcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcd",
  certPassword: "clave-del-certificado",
};

const ENV = {
  DIAN_ENVIRONMENT: "habilitacion",
  DIAN_SOFTWARE_ID: "56f2ae4e-9812-4fad-9255-08fcfcd5ccb0",
  DIAN_SOFTWARE_PIN: SECRETS.pin,
  DIAN_TEST_SET_ID: "11111111-2222-4333-8444-555555555555",
  DIAN_TEST_TECHNICAL_KEY: SECRETS.testKey,
  DIAN_TECHNICAL_KEY: SECRETS.prodKey,
  DIAN_CERT_P12_BASE64: "",
  DIAN_CERT_PASSWORD: "",
};

const errorOf = (env: Record<string, string | undefined>) => {
  try {
    loadDianConfig(env);
  } catch (error) {
    return error;
  }
  throw new Error("Se esperaba un error.");
};

describe("variables de entorno DIAN", () => {
  it("en habilitación usa la clave técnica de pruebas y el ambiente 2", () => {
    const config = loadDianConfig(ENV);
    expect(config.environment).toBe("habilitacion");
    expect(config.ambientCode).toBe("2");
    expect(config.technicalKey).toBe(SECRETS.testKey);
    expect(config.softwarePin).toBe(SECRETS.pin);
    expect(config.testSetId).toBe(ENV.DIAN_TEST_SET_ID);
    expect(config.certificate).toBeNull();
  });

  it("en producción usa DIAN_TECHNICAL_KEY y el ambiente 1", () => {
    const config = loadDianConfig({ ...ENV, DIAN_ENVIRONMENT: "produccion", DIAN_TEST_TECHNICAL_KEY: "" });
    expect(config.ambientCode).toBe("1");
    expect(config.technicalKey).toBe(SECRETS.prodKey);
  });

  it("vacías (como en .env.example) cuentan como ausentes y el error solo nombra las variables", () => {
    const error = errorOf({ ...ENV, DIAN_SOFTWARE_PIN: "", DIAN_TEST_TECHNICAL_KEY: " " });
    expect(error).toBeInstanceOf(DianConfigError);
    expect((error as DianConfigError).variables).toEqual(["DIAN_SOFTWARE_PIN", "DIAN_TEST_TECHNICAL_KEY"]);
    expect((error as Error).message).toBe("Configuración DIAN incompleta: faltan DIAN_SOFTWARE_PIN, DIAN_TEST_TECHNICAL_KEY.");
    expect((errorOf({}) as DianConfigError).variables).toEqual([
      "DIAN_ENVIRONMENT",
      "DIAN_SOFTWARE_ID",
      "DIAN_SOFTWARE_PIN",
      "DIAN_TEST_TECHNICAL_KEY",
    ]);
    // En producción la que falta es la clave de producción.
    expect((errorOf({ ...ENV, DIAN_ENVIRONMENT: "produccion", DIAN_TECHNICAL_KEY: "" }) as DianConfigError).variables).toEqual([
      "DIAN_TECHNICAL_KEY",
    ]);
  });

  it("un valor inválido se rechaza sin repetirlo en el error", () => {
    const badKey = "no-es-hexadecimal-SECRETO";
    const error = errorOf({ ...ENV, DIAN_ENVIRONMENT: "pruebas", DIAN_TEST_TECHNICAL_KEY: badKey });
    expect((error as DianConfigError).variables).toEqual(["DIAN_ENVIRONMENT", "DIAN_TEST_TECHNICAL_KEY"]);
    const shown = `${(error as Error).message} ${inspect(error)} ${JSON.stringify(error)}`;
    expect(shown).not.toContain(badKey);
    expect(shown).not.toContain("pruebas");
    expect(shown).not.toContain(SECRETS.pin);
  });

  it("el certificado va con su contraseña", () => {
    expect((errorOf({ ...ENV, DIAN_CERT_P12_BASE64: "TUlJQ2Rn" }) as DianConfigError).variables).toEqual(["DIAN_CERT_PASSWORD"]);
    const config = loadDianConfig({ ...ENV, DIAN_CERT_P12_BASE64: "TUlJQ2Rn", DIAN_CERT_PASSWORD: SECRETS.certPassword });
    expect(config.certificate).toEqual({ p12Base64: "TUlJQ2Rn", password: SECRETS.certPassword });
  });

  it("la configuración no deja ver sus secretos al registrarla", () => {
    const config = loadDianConfig({ ...ENV, DIAN_CERT_P12_BASE64: "TUlJQ2Rn", DIAN_CERT_PASSWORD: SECRETS.certPassword });
    const shown = [JSON.stringify(config), JSON.stringify({ config }), inspect(config), inspect({ config }), String(config), `${config}`];
    for (const text of shown) {
      for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
    }
    expect(JSON.stringify({ config })).toBe('{"config":"[DianConfig: oculto]"}');
  });
});

describe("facturación configurada en el entorno", () => {
  const CERT = { DIAN_CERT_P12_BASE64: "QUJDRA==", DIAN_CERT_PASSWORD: SECRETS.certPassword };

  it("sin ninguna variable DIAN no está configurada (app de pruebas en Vercel)", () => {
    expect(isDianConfigured({})).toBe(false);
  });

  it("sin certificado, o sin set de pruebas en habilitación con el método set, no está configurada", () => {
    expect(isDianConfigured(ENV)).toBe(false);
    expect(isDianConfigured({ ...ENV, ...CERT, DIAN_HABILITACION_METHOD: "set", DIAN_TEST_SET_ID: "" })).toBe(false);
  });

  it("en habilitación con SendBillSync (por defecto) no hace falta el set de pruebas", () => {
    expect(isDianConfigured({ ...ENV, ...CERT, DIAN_TEST_SET_ID: "" })).toBe(true);
    expect(isDianConfigured({ ...ENV, ...CERT, DIAN_HABILITACION_METHOD: "sync", DIAN_TEST_SET_ID: "" })).toBe(true);
  });

  it("con todo lo necesario para firmar y enviar está configurada", () => {
    expect(isDianConfigured({ ...ENV, ...CERT })).toBe(true);
    expect(isDianConfigured({ ...ENV, ...CERT, DIAN_ENVIRONMENT: "produccion", DIAN_TEST_SET_ID: "" })).toBe(true);
  });

  it("DIAN_HABILITACION_METHOD: sync por defecto, set si se indica, y cualquier otro valor no es válido", () => {
    expect(loadDianConfig(ENV).habilitacionMethod).toBe("sync");
    expect(loadDianConfig({ ...ENV, DIAN_HABILITACION_METHOD: "" }).habilitacionMethod).toBe("sync");
    expect(loadDianConfig({ ...ENV, DIAN_HABILITACION_METHOD: "set" }).habilitacionMethod).toBe("set");
    expect(() => loadDianConfig({ ...ENV, DIAN_HABILITACION_METHOD: "async" })).toThrow(
      "Configuración DIAN incompleta: no son válidas DIAN_HABILITACION_METHOD.",
    );
  });

  it("una variable presente pero inválida cuenta como configurada: el fallo se alerta al facturar", () => {
    expect(isDianConfigured({ ...ENV, ...CERT, DIAN_SOFTWARE_ID: "no-es-uuid" })).toBe(true);
  });
});
