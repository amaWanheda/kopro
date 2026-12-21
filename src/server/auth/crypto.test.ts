import { describe, expect, it } from "vitest";

import { documentLast4, hashDocument, hmacHex } from "./crypto";

const SECRET = "s".repeat(32);
const OTHER = "o".repeat(32);

describe("hashDocument", () => {
  it("es determinista y cumple el formato de la base de datos", () => {
    const h = hashDocument(SECRET, "1020304050");
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(hashDocument(SECRET, "1020304050")).toBe(h);
  });

  it("cambia con el secreto y con la cédula", () => {
    const h = hashDocument(SECRET, "1020304050");
    expect(hashDocument(OTHER, "1020304050")).not.toBe(h);
    expect(hashDocument(SECRET, "1020304051")).not.toBe(h);
  });

  it("separa dominios: no coincide con otro uso del mismo secreto", () => {
    expect(hashDocument(SECRET, "123456")).not.toBe(hmacHex(SECRET, "123456"));
  });

  it("rechaza algo que no sean dígitos", () => {
    expect(() => hashDocument(SECRET, "1.020.304")).toThrow();
  });
});

describe("documentLast4", () => {
  it("devuelve los últimos cuatro dígitos", () => {
    expect(documentLast4("1020304050")).toBe("4050");
    expect(documentLast4("0007")).toBe("0007");
  });

  it("rechaza cédulas muy cortas", () => {
    expect(() => documentLast4("123")).toThrow();
  });
});
