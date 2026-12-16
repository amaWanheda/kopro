import { describe, expect, it } from "vitest";

import { identifySchema, otpSchema, resendSchema } from "./login";

describe("identifySchema", () => {
  it("acepta cédula, torre y apartamento juntos", () => {
    const parsed = identifySchema.parse({ cedula: " 1020304050 ", tower: "4", unit: "802" });
    expect(parsed).toEqual({ cedula: "1020304050", tower: "4", unit: "802" });
  });

  it("exige la cédula y el apartamento a la vez", () => {
    expect(identifySchema.safeParse({ cedula: "1020304050", tower: "4" }).success).toBe(false);
    expect(identifySchema.safeParse({ tower: "4", unit: "802" }).success).toBe(false);
    expect(identifySchema.safeParse({ cedula: "1020304050", tower: "4", unit: "" }).success).toBe(
      false,
    );
  });

  it("rechaza cédulas con puntos o muy cortas", () => {
    const base = { tower: "4", unit: "802" };
    expect(identifySchema.safeParse({ ...base, cedula: "1.020.304" }).success).toBe(false);
    expect(identifySchema.safeParse({ ...base, cedula: "12345" }).success).toBe(false);
    expect(identifySchema.safeParse({ ...base, cedula: "12345678901" }).success).toBe(false);
  });

  it("deja la torre vacía como null y normaliza letras a mayúscula", () => {
    expect(identifySchema.parse({ cedula: "1020304050", tower: "", unit: "12" }).tower).toBeNull();
    expect(identifySchema.parse({ cedula: "1020304050", tower: "b", unit: "12" }).tower).toBe("B");
  });

  it("rechaza torres con símbolos o muy largas", () => {
    expect(identifySchema.safeParse({ cedula: "1020304050", tower: "4-A", unit: "1" }).success).toBe(
      false,
    );
    expect(identifySchema.safeParse({ cedula: "1020304050", tower: "ABCD", unit: "1" }).success).toBe(
      false,
    );
  });
});

describe("otpSchema", () => {
  it("exige seis dígitos", () => {
    expect(otpSchema.safeParse({ code: "123456" }).success).toBe(true);
    expect(otpSchema.safeParse({ code: "12345" }).success).toBe(false);
    expect(otpSchema.safeParse({ code: "12a456" }).success).toBe(false);
  });
});

describe("resendSchema", () => {
  it("solo acepta WhatsApp o SMS", () => {
    expect(resendSchema.safeParse({ channel: "sms" }).success).toBe(true);
    expect(resendSchema.safeParse({ channel: "email" }).success).toBe(false);
  });
});
