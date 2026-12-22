import { afterEach, describe, expect, it, vi } from "vitest";

import { getStaffAuthEnv } from "./auth/env";
import { safeErrorDetail } from "./errors";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("safeErrorDetail", () => {
  it("si falta configuración, el log dice qué variable (solo el nombre, nunca el valor)", () => {
    vi.stubEnv("BETTER_AUTH_SECRET", "");
    let caught: unknown;
    try {
      getStaffAuthEnv();
    } catch (error) {
      caught = error;
    }
    expect(safeErrorDetail(caught)).toMatch(/BETTER_AUTH_SECRET/);
  });

  it.each(["", "corto", "no-es-url"])("con APP_URL=%j y un secreto corto lo dice", (value) => {
    vi.stubEnv("BETTER_AUTH_SECRET", "corto");
    vi.stubEnv("APP_URL", value);
    expect(() => getStaffAuthEnv()).toThrow(/BETTER_AUTH_SECRET, APP_URL/);
  });

  it("de un error cualquiera solo registra el tipo, no el mensaje", () => {
    expect(safeErrorDetail(new Error("ana@demo.co"))).toBe("Error");
  });
});
