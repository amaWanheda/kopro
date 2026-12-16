import { describe, expect, it } from "vitest";

import { identifySchema, otpSchema } from "./login";

describe("identifySchema", () => {
  it("acepta una cédula válida", () => {
    expect(identifySchema.safeParse({ method: "cedula", cedula: "1020304050" }).success).toBe(true);
  });

  it("rechaza cédulas con puntos o muy cortas", () => {
    expect(identifySchema.safeParse({ method: "cedula", cedula: "1.020.304" }).success).toBe(false);
    expect(identifySchema.safeParse({ method: "cedula", cedula: "12345" }).success).toBe(false);
  });

  it("acepta torre y apartamento", () => {
    expect(
      identifySchema.safeParse({ method: "apartamento", tower: "4", unit: "802" }).success,
    ).toBe(true);
  });

  it("rechaza un apartamento vacío", () => {
    expect(
      identifySchema.safeParse({ method: "apartamento", tower: "4", unit: "" }).success,
    ).toBe(false);
  });
});

describe("otpSchema", () => {
  it("exige seis dígitos", () => {
    expect(otpSchema.safeParse({ code: "123456" }).success).toBe(true);
    expect(otpSchema.safeParse({ code: "12345" }).success).toBe(false);
    expect(otpSchema.safeParse({ code: "12a456" }).success).toBe(false);
  });
});
