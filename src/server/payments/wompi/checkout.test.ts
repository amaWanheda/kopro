import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { buildWebCheckout, WOMPI_CHECKOUT_URL } from "./checkout";

const config = { publicKey: "pub_test_abc", integritySecret: "test_integrity_xyz" };
const REDIRECT = "https://portal.example.co/portal/pagos/resultado";
const EXPIRES = new Date("2026-12-18T15:30:00.000Z");
const intent = (amount: number) => ({ reference: "KP-ABC", amount, expiresAt: EXPIRES });

describe("buildWebCheckout", () => {
  it("arma los campos del Web Checkout con redirect-url y expiration-time firmado", () => {
    const checkout = buildWebCheckout(config, intent(683_000), REDIRECT);
    expect(checkout.action).toBe(WOMPI_CHECKOUT_URL);
    expect(checkout.action).toBe("https://checkout.wompi.co/p/");
    expect(Object.fromEntries(checkout.fields.map((f) => [f.name, f.value]))).toEqual({
      "public-key": "pub_test_abc",
      currency: "COP",
      "amount-in-cents": "68300000",
      reference: "KP-ABC",
      // <referencia><centavos><moneda><expiración><secreto>, como en docs.wompi.co.
      "signature:integrity": createHash("sha256")
        .update("KP-ABC68300000COP2026-12-18T15:30:00.000Ztest_integrity_xyz")
        .digest("hex"),
      "redirect-url": REDIRECT,
      "expiration-time": "2026-12-18T15:30:00.000Z",
    });
  });

  it("nunca envía el secreto de integridad ni la llave privada", () => {
    const checkout = buildWebCheckout(config, intent(1), REDIRECT);
    expect(JSON.stringify(checkout)).not.toContain("test_integrity_xyz");
  });

  it("rechaza montos que no son pesos enteros positivos", () => {
    expect(() => buildWebCheckout(config, intent(0), REDIRECT)).toThrow(RangeError);
    expect(() => buildWebCheckout(config, intent(10.5), REDIRECT)).toThrow(RangeError);
  });
});
