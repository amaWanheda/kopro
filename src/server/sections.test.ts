import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SECTION_GATES, SECTIONS } from "@/config/sections";

import {
  assertSectionAvailable,
  isLocalPreview,
  isSectionOpen,
  localPreviewSlugs,
  SectionUnavailableError,
} from "./sections";

const LOCAL_DB = "mysql://kopro:clave@127.0.0.1:3306/kopro_dev";

/** Las tres condiciones de la vista previa local. */
function localDev() {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("DATABASE_URL", LOCAL_DB);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isLocalPreview e isSectionOpen", () => {
  beforeEach(localDev);

  it("con las tres condiciones, abre la sección con código aún bloqueada", () => {
    expect(isLocalPreview()).toBe(true);
    expect(isSectionOpen("estado-de-cuenta")).toBe(true);
    expect(isSectionOpen("paz-y-salvo")).toBe(true);
    expect(isSectionOpen("reservas")).toBe(true);
    expect(isSectionOpen("pqr")).toBe(true);
    expect(isSectionOpen("circulares")).toBe(true);
    expect(isSectionOpen("mantenimiento")).toBe(true);
    expect(localPreviewSlugs("admin")).toEqual(["estado-de-cuenta", "paz-y-salvo", "reservas", "pqr", "circulares", "porteria", "mantenimiento"]);
    expect(localPreviewSlugs("portal")).toEqual(["estado-de-cuenta", "paz-y-salvo", "reservas", "pqr", "circulares", "porteria"]);
    expect(() => assertSectionAvailable("admin", "estado-de-cuenta")).not.toThrow();
    expect(() => assertSectionAvailable("portal", "estado-de-cuenta")).not.toThrow();
    expect(() => assertSectionAvailable("portal", "paz-y-salvo")).not.toThrow();
    expect(() => assertSectionAvailable("admin", "reservas")).not.toThrow();
    expect(() => assertSectionAvailable("portal", "reservas")).not.toThrow();
    expect(() => assertSectionAvailable("admin", "pqr")).not.toThrow();
    expect(() => assertSectionAvailable("portal", "pqr")).not.toThrow();
    expect(() => assertSectionAvailable("admin", "circulares")).not.toThrow();
    expect(() => assertSectionAvailable("portal", "circulares")).not.toThrow();
    expect(() => assertSectionAvailable("admin", "mantenimiento")).not.toThrow();
    // Mantenimiento es solo del panel: en el portal nunca se abre.
    expect(() => assertSectionAvailable("portal", "mantenimiento")).toThrow(SectionUnavailableError);
  });

  it("también con localhost", () => {
    vi.stubEnv("DATABASE_URL", "mysql://kopro:clave@localhost/kopro_dev");
    expect(isSectionOpen("estado-de-cuenta")).toBe(true);
  });

  it.each([
    ["NODE_ENV=production", () => vi.stubEnv("NODE_ENV", "production")],
    ["NODE_ENV=test", () => vi.stubEnv("NODE_ENV", "test")],
    ["VERCEL=1", () => vi.stubEnv("VERCEL", "1")],
    ["una base remota", () => vi.stubEnv("DATABASE_URL", "mysql://kopro:clave@db.layerbase.example:3306/kopro")],
    ["sin DATABASE_URL", () => vi.stubEnv("DATABASE_URL", undefined)],
    ["una DATABASE_URL inválida", () => vi.stubEnv("DATABASE_URL", "no es una url")],
  ])("cerrada con %s", (_, change) => {
    change();
    expect(isLocalPreview()).toBe(false);
    expect(isSectionOpen("estado-de-cuenta")).toBe(false);
    expect(isSectionOpen("paz-y-salvo")).toBe(false);
    expect(isSectionOpen("reservas")).toBe(false);
    expect(isSectionOpen("pqr")).toBe(false);
    expect(isSectionOpen("circulares")).toBe(false);
    expect(isSectionOpen("mantenimiento")).toBe(false);
    expect(isSectionOpen("porteria")).toBe(false);
    expect(localPreviewSlugs("admin")).toEqual([]);
    expect(() => assertSectionAvailable("admin", "estado-de-cuenta")).toThrow(SectionUnavailableError);
    expect(() => assertSectionAvailable("portal", "estado-de-cuenta")).toThrow(SectionUnavailableError);
    expect(() => assertSectionAvailable("admin", "paz-y-salvo")).toThrow(SectionUnavailableError);
    expect(() => assertSectionAvailable("portal", "reservas")).toThrow(SectionUnavailableError);
    expect(() => assertSectionAvailable("admin", "pqr")).toThrow(SectionUnavailableError);
    expect(() => assertSectionAvailable("portal", "pqr")).toThrow(SectionUnavailableError);
    expect(() => assertSectionAvailable("admin", "circulares")).toThrow(SectionUnavailableError);
    expect(() => assertSectionAvailable("portal", "circulares")).toThrow(SectionUnavailableError);
    expect(() => assertSectionAvailable("admin", "mantenimiento")).toThrow(SectionUnavailableError);
    expect(() => assertSectionAvailable("admin", "porteria")).toThrow(SectionUnavailableError);
    expect(() => assertSectionAvailable("portal", "porteria")).toThrow(SectionUnavailableError);
  });

  it("una sección sin código (built: false) sigue cerrada en local", () => {
    expect(isSectionOpen("asambleas")).toBe(false);
    expect(() => assertSectionAvailable("admin", "asambleas")).toThrow(SectionUnavailableError);
  });

  it("una desconocida o de otra área nunca está abierta", () => {
    expect(isSectionOpen("no-existe")).toBe(false);
    expect(() => assertSectionAvailable("admin", "no-existe")).toThrow(SectionUnavailableError);
    expect(() => assertSectionAvailable("portal", "cuotas")).toThrow(SectionUnavailableError);
  });
});

describe("assertSectionAvailable fuera de local", () => {
  beforeEach(() => vi.stubEnv("NODE_ENV", "production"));

  it("deja pasar una sección disponible", () => {
    expect(isSectionOpen("pagos")).toBe(true);
    expect(() => assertSectionAvailable("admin", "pagos")).not.toThrow();
    expect(() => assertSectionAvailable("portal", "pagar")).not.toThrow();
  });

  it("bloquea una sección «coming_soon» y una desconocida", () => {
    expect(() => assertSectionAvailable("admin", "reservas")).toThrow(SectionUnavailableError);
    expect(() => assertSectionAvailable("portal", "pqr")).toThrow(SectionUnavailableError);
    expect(() => assertSectionAvailable("portal", "circulares")).toThrow(SectionUnavailableError);
    expect(() => assertSectionAvailable("admin", "mantenimiento")).toThrow(SectionUnavailableError);
    expect(() => assertSectionAvailable("admin", "no-existe")).toThrow(SectionUnavailableError);
  });
});

/**
 * Toda sección con código, mientras exista, debe bloquearse en el servidor en
 * cada página, route handler y server action de sus carpetas: así no se olvida
 * en las próximas secciones.
 */
describe("las secciones con código llaman a la comprobación del servidor", () => {
  const APP = path.join(process.cwd(), "src", "app");
  const FOLDERS = { admin: path.join(APP, "(admin)", "admin"), portal: path.join(APP, "(portal)", "portal") } as const;
  const CHECKED = new Set(["page.tsx", "route.ts", "actions.ts"]);

  function filesUnder(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return filesUnder(full);
      return CHECKED.has(entry.name) ? [full] : [];
    });
  }

  const built = (["admin", "portal"] as const).flatMap((area) =>
    SECTIONS[area].filter((s) => Object.hasOwn(SECTION_GATES, s.slug) && s.built).map((s) => ({ area, slug: s.slug })),
  );

  it("hay al menos una sección con código bloqueada", () => {
    expect(built.length).toBeGreaterThan(0);
  });

  it.each(built)("$area/$slug", ({ area, slug }) => {
    const files = filesUnder(path.join(FOLDERS[area], slug));
    expect(files.length).toBeGreaterThan(0);
    const check = new RegExp(
      `\\b(requireSection|assertSectionAvailable)\\(\\s*"${area}",\\s*"${slug}"\\s*\\)|\\bisSectionOpen\\(\\s*"${slug}"\\s*\\)`,
    );
    for (const file of files) {
      expect(readFileSync(file, "utf8"), path.relative(process.cwd(), file)).toMatch(check);
    }
  });
});
