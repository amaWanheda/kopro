import { describe, expect, it } from "vitest";

import {
  documentLast4,
  generateOtpCode,
  hashDocument,
  hashOtp,
  hmacHex,
  safeEqualHex,
} from "./crypto";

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

  it("separa dominios: no coincide con el hash de un código", () => {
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

describe("hashOtp", () => {
  it("ata el código al reto", () => {
    const a = hashOtp(SECRET, "reto-a", "123456");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(hashOtp(SECRET, "reto-b", "123456")).not.toBe(a);
    expect(hashOtp(SECRET, "reto-a", "123457")).not.toBe(a);
  });
});

describe("generateOtpCode", () => {
  it("genera solo dígitos con la longitud pedida", () => {
    for (let i = 0; i < 200; i++) expect(generateOtpCode(6)).toMatch(/^\d{6}$/);
  });
});

describe("safeEqualHex", () => {
  it("compara hashes", () => {
    const h = hmacHex(SECRET, "x");
    expect(safeEqualHex(h, h)).toBe(true);
    expect(safeEqualHex(h, hmacHex(SECRET, "y"))).toBe(false);
  });

  it("no acepta longitudes distintas ni vacíos", () => {
    expect(safeEqualHex("aa", "aabb")).toBe(false);
    expect(safeEqualHex("", "")).toBe(false);
  });
});
