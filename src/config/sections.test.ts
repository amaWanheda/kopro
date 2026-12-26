import { describe, expect, it } from "vitest";

import { ADMIN_SECTIONS, findSection, isSectionAvailable, PORTAL_SECTIONS, SECTION_GATES, type SectionGate, SECTIONS } from "./sections";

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

  it("sin código viven en /{área}/secciones/{slug}; con código, en su ruta real", () => {
    for (const area of ["admin", "portal"] as const) {
      for (const s of SECTIONS[area].filter((x) => x.status === "coming_soon")) {
        expect(s.href).toBe(s.built ? `/${area}/${s.slug}` : `/${area}/secciones/${s.slug}`);
      }
    }
  });

  it.each(["estado-de-cuenta", "paz-y-salvo", "reservas", "pqr", "circulares", "porteria"] as const)("%s tiene código pero sigue bloqueada para el cliente, en el panel y en el portal", (slug) => {
    expect(SECTION_GATES[slug]).toEqual({ status: "coming_soon", built: true });
    for (const area of ["admin", "portal"] as const) {
      expect(findSection(area, slug)).toMatchObject({ status: "coming_soon", built: true, href: `/${area}/${slug}` });
      expect(isSectionAvailable(area, slug)).toBe(false);
    }
  });

  it("mantenimiento tiene código, sigue bloqueada y es solo del panel", () => {
    expect(SECTION_GATES.mantenimiento).toEqual({ status: "coming_soon", built: true });
    expect(findSection("admin", "mantenimiento")).toMatchObject({ status: "coming_soon", built: true, href: "/admin/mantenimiento" });
    expect(isSectionAvailable("admin", "mantenimiento")).toBe(false);
    expect(findSection("portal", "mantenimiento")).toBeUndefined();
  });

  it("solo estado de cuenta, paz y salvo, reservas, PQR, circulares, portería y mantenimiento tienen código entre las bloqueadas", () => {
    expect(Object.entries(SECTION_GATES).filter(([, g]) => g.built).map(([slug]) => slug)).toEqual([
      "estado-de-cuenta",
      "paz-y-salvo",
      "reservas",
      "pqr",
      "circulares",
      "porteria",
      "mantenimiento",
    ]);
  });

  it("portería se llama «Visitas y paquetes» en el portal", () => {
    expect(findSection("portal", "porteria")).toMatchObject({ name: "Visitas y paquetes", status: "coming_soon", href: "/portal/porteria" });
    expect(findSection("admin", "porteria")).toMatchObject({ name: "Portería", status: "coming_soon", href: "/admin/porteria" });
  });

  it("circulares: comunicados en el portal, sin WhatsApp ni correo por ahora", () => {
    expect(findSection("admin", "circulares")?.description).toBe("Comunicados para los residentes en el portal.");
  });

  it("ninguna sección disponible sin código, y el mapa manda en las dos áreas", () => {
    for (const [slug, gate] of Object.entries(SECTION_GATES) as [string, SectionGate][]) {
      if (gate.status === "available") expect(gate.built, slug).toBe(true);
      for (const area of ["admin", "portal"] as const) {
        const s = findSection(area, slug);
        if (s) expect({ status: s.status, built: s.built }, `${area}/${slug}`).toEqual(gate);
      }
    }
    for (const area of ["admin", "portal"] as const) {
      for (const s of SECTIONS[area]) {
        if (s.status === "available") expect(s.built, `${area}/${s.slug}`).toBe(true);
        if (s.status === "coming_soon") expect(Object.hasOwn(SECTION_GATES, s.slug), `${area}/${s.slug}`).toBe(true);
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
