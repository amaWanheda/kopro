import { describe, expect, it } from "vitest";

import { assertSectionAvailable, SectionUnavailableError } from "./sections";

describe("assertSectionAvailable", () => {
  it("deja pasar una sección disponible", () => {
    expect(() => assertSectionAvailable("admin", "pagos")).not.toThrow();
    expect(() => assertSectionAvailable("portal", "pagar")).not.toThrow();
  });

  it("bloquea una sección «coming_soon» y una desconocida", () => {
    expect(() => assertSectionAvailable("admin", "reservas")).toThrow(SectionUnavailableError);
    expect(() => assertSectionAvailable("portal", "pqr")).toThrow(SectionUnavailableError);
    expect(() => assertSectionAvailable("admin", "no-existe")).toThrow(SectionUnavailableError);
  });
});
