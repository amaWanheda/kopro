import { describe, expect, it } from "vitest";

import { parseWompiEnv } from "./env";

const sandbox = {
  WOMPI_ENV: "sandbox",
  NEXT_PUBLIC_WOMPI_PUBLIC_KEY: "pub_test_abc",
  WOMPI_PRIVATE_KEY: "prv_test_abc",
  WOMPI_INTEGRITY_SECRET: "test_integrity_abc",
  WOMPI_EVENTS_SECRET: "test_events_abc",
};

const production = {
  WOMPI_ENV: "production",
  NEXT_PUBLIC_WOMPI_PUBLIC_KEY: "pub_prod_abc",
  WOMPI_PRIVATE_KEY: "prv_prod_abc",
  WOMPI_INTEGRITY_SECRET: "prod_integrity_abc",
  WOMPI_EVENTS_SECRET: "prod_events_abc",
};

describe("parseWompiEnv", () => {
  it("usa la URL de sandbox en sandbox", () => {
    expect(parseWompiEnv(sandbox)).toMatchObject({
      environment: "sandbox",
      apiBaseUrl: "https://sandbox.wompi.co/v1",
      publicKey: "pub_test_abc",
    });
  });

  it("usa la URL de producción en producción", () => {
    expect(parseWompiEnv(production).apiBaseUrl).toBe("https://production.wompi.co/v1");
  });

  it("exige el ambiente y cada llave", () => {
    expect(() => parseWompiEnv({ ...sandbox, WOMPI_ENV: "prod" })).toThrow(/WOMPI_ENV/);
    expect(() => parseWompiEnv({ ...sandbox, WOMPI_EVENTS_SECRET: undefined })).toThrow(
      /WOMPI_EVENTS_SECRET/,
    );
    expect(() => parseWompiEnv({ ...sandbox, WOMPI_PRIVATE_KEY: "  " })).toThrow(/WOMPI_PRIVATE_KEY/);
  });

  it("no deja mezclar llaves de sandbox y producción", () => {
    expect(() => parseWompiEnv({ ...sandbox, WOMPI_PRIVATE_KEY: "prv_prod_abc" })).toThrow(
      /WOMPI_PRIVATE_KEY/,
    );
    expect(() => parseWompiEnv({ ...production, WOMPI_ENV: "sandbox" })).toThrow(/NEXT_PUBLIC_WOMPI_PUBLIC_KEY/);
  });

  it("admite otra URL de la API solo en sandbox (Wompi simulado de las pruebas)", () => {
    expect(parseWompiEnv({ ...sandbox, WOMPI_API_BASE_URL: "http://127.0.0.1:5646/wompi/v1/" }).apiBaseUrl).toBe(
      "http://127.0.0.1:5646/wompi/v1",
    );
    expect(parseWompiEnv({ ...sandbox, WOMPI_API_BASE_URL: "" }).apiBaseUrl).toBe("https://sandbox.wompi.co/v1");
    expect(() => parseWompiEnv({ ...production, WOMPI_API_BASE_URL: "https://otro.example/v1" })).toThrow(
      /WOMPI_API_BASE_URL/,
    );
    expect(() => parseWompiEnv({ ...sandbox, WOMPI_API_BASE_URL: "ftp://x" })).toThrow(/WOMPI_API_BASE_URL/);
  });

  it("no incluye los valores en el error", () => {
    try {
      parseWompiEnv({ ...sandbox, WOMPI_INTEGRITY_SECRET: "prod_integrity_SECRETO" });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).toContain("WOMPI_INTEGRITY_SECRET");
      expect(String(error)).not.toContain("SECRETO");
    }
  });
});
