import { afterEach, describe, expect, it, vi } from "vitest";

import { getStaffPasswordRedirectUrl } from "./auth/env";
import { safeErrorDetail } from "./errors";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("safeErrorDetail", () => {
  it("si falta configuración, el log dice qué variable (solo el nombre, nunca el valor)", () => {
    vi.stubEnv("STAFF_PASSWORD_REDIRECT_URL", "");
    let caught: unknown;
    try {
      getStaffPasswordRedirectUrl();
    } catch (error) {
      caught = error;
    }
    expect(safeErrorDetail(caught)).toMatch(/STAFF_PASSWORD_REDIRECT_URL/);
  });

  it.each(["", "no-es-url", "https://app.test/otra-ruta"])(
    "con STAFF_PASSWORD_REDIRECT_URL=%j también lo dice",
    (value) => {
      vi.stubEnv("STAFF_PASSWORD_REDIRECT_URL", value);
      expect(() => getStaffPasswordRedirectUrl()).toThrow(/STAFF_PASSWORD_REDIRECT_URL/);
    },
  );

  it("de un error cualquiera solo registra el tipo, no el mensaje", () => {
    expect(safeErrorDetail(new Error("ana@demo.co"))).toBe("Error");
  });
});
