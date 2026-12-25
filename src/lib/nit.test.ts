import { describe, expect, it } from "vitest";

import { formatNit, isValidNit, nitCheckDigit, splitNit } from "./nit";

describe("NIT", () => {
  it("calcula el dígito de verificación de la DIAN", () => {
    expect(nitCheckDigit("902122046")).toBe(4);
    expect(nitCheckDigit("900123456")).toBe(8);
    expect(nitCheckDigit("860002964")).toBe(4);
  });

  it("valida número y dígito", () => {
    expect(isValidNit("902122046-4")).toBe(true);
    expect(isValidNit("902122046-5")).toBe(false);
    expect(isValidNit("9021220464")).toBe(false);
    expect(isValidNit("abc-1")).toBe(false);
  });

  it("formatea con puntos de miles", () => {
    expect(formatNit("902122046-4")).toBe("902.122.046-4");
    expect(formatNit("900123456")).toBe("900.123.456");
  });

  it("separa el número y el dígito de verificación", () => {
    expect(splitNit("902122046-4")).toEqual({ number: "902122046", dv: "4" });
    expect(() => splitNit("902122046")).toThrow(RangeError);
  });
});
