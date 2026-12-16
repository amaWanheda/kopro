import { describe, expect, it } from "vitest";

import { findModuleBySlug, isModuleEnabled, MODULES, MODULE_KEYS } from "./modules";

describe("módulos", () => {
  it("detecta un módulo activo", () => {
    expect(isModuleEnabled(["payments"], "payments")).toBe(true);
  });

  it("bloquea un módulo no contratado", () => {
    expect(isModuleEnabled(["payments"], "reservations")).toBe(false);
  });

  it("encuentra un módulo por su slug en español", () => {
    expect(findModuleBySlug("reservas")?.key).toBe("reservations");
    expect(findModuleBySlug("no-existe")).toBeUndefined();
  });

  it("todos los slugs son únicos", () => {
    const slugs = MODULE_KEYS.map((k) => MODULES[k].slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });
});
