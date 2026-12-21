import { describe, expect, it } from "vitest";

import { ADMIN_SECTIONS, findSection, isSectionAvailable, PORTAL_SECTIONS, SECTIONS } from "./sections";

describe("secciones", () => {
  it("la versión 1 y lo que ya funciona están disponibles", () => {
    for (const slug of ["lotes", "residentes", "pagos", "cuotas", "mora", "alertas"]) {
      expect(isSectionAvailable("admin", slug)).toBe(true);
    }
    for (const slug of ["inicio", "pagar", "pagos"]) expect(isSectionAvailable("portal", slug)).toBe(true);
  });

  it("las próximas secciones están bloqueadas", () => {
    for (const slug of ["recordatorios", "estado-de-cuenta", "acuerdos-de-pago", "paz-y-salvo", "reservas", "pqr", "circulares", "porteria", "asambleas", "mantenimiento"]) {
      expect(isSectionAvailable("admin", slug)).toBe(false);
    }
    expect(isSectionAvailable("portal", "reservas")).toBe(false);
  });

  it("una sección desconocida o de otra área no está disponible", () => {
    expect(findSection("admin", "no-existe")).toBeUndefined();
    expect(isSectionAvailable("admin", "no-existe")).toBe(false);
    expect(isSectionAvailable("portal", "cuotas")).toBe(false);
  });

  it("las «coming_soon» viven en /{área}/secciones/{slug}", () => {
    for (const area of ["admin", "portal"] as const) {
      for (const s of SECTIONS[area].filter((x) => x.status === "coming_soon")) {
        expect(s.href).toBe(`/${area}/secciones/${s.slug}`);
      }
    }
  });

  it("slugs y rutas únicos por área", () => {
    for (const list of [ADMIN_SECTIONS, PORTAL_SECTIONS]) {
      expect(new Set(list.map((s) => s.slug)).size).toBe(list.length);
      expect(new Set(list.map((s) => s.href)).size).toBe(list.length);
    }
  });
});
