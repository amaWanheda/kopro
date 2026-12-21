import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { integritySignature } from "./signature";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

// Ejemplo de la documentación oficial de Wompi (widget y checkout web).
const DOCS_SECRET = "prod_integrity_Z5mMke9x0k8gpErbDqwrJXMqsI6SFli6";
const DOCS_REFERENCE = "sk8-438k4-xmxm392-sn2m";

describe("integritySignature", () => {
  it("reproduce el ejemplo de la documentación de Wompi ($24.900 = 2490000 centavos)", () => {
    expect(integritySignature({ reference: DOCS_REFERENCE, amountCop: 24_900 }, DOCS_SECRET)).toBe(
      "37c8407747e595535433ef8f6a811d853cd943046624a0ec04662b17bbf33bf5",
    );
  });

  it("incluye la expiración entre la moneda y el secreto, en ISO 8601 UTC", () => {
    const expirationTime = new Date("2023-06-09T20:28:50.000Z");
    expect(
      integritySignature({ reference: DOCS_REFERENCE, amountCop: 24_900, expirationTime }, DOCS_SECRET),
    ).toBe(
      sha256(`${DOCS_REFERENCE}2490000COP2023-06-09T20:28:50.000Z${DOCS_SECRET}`),
    );
  });

  it("firma en centavos: cambia si cambia el monto en un peso", () => {
    const a = integritySignature({ reference: "KP-1", amountCop: 348_000 }, "test_integrity_x");
    const b = integritySignature({ reference: "KP-1", amountCop: 348_001 }, "test_integrity_x");
    expect(a).toBe(sha256("KP-134800000COPtest_integrity_x"));
    expect(a).not.toBe(b);
  });

  it("devuelve 64 caracteres hex en minúscula", () => {
    expect(integritySignature({ reference: "KP-1", amountCop: 1 }, "test_integrity_x")).toMatch(
      /^[0-9a-f]{64}$/,
    );
  });

  it("rechaza montos que no son pesos enteros positivos", () => {
    for (const amountCop of [0, -1, 1000.5, Number.NaN]) {
      expect(() => integritySignature({ reference: "KP-1", amountCop }, "test_integrity_x")).toThrow(
        RangeError,
      );
    }
  });

  it("rechaza referencia o secreto vacíos", () => {
    expect(() => integritySignature({ reference: "", amountCop: 1 }, "test_integrity_x")).toThrow();
    expect(() => integritySignature({ reference: "KP-1", amountCop: 1 }, "")).toThrow();
  });
});
