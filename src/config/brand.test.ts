import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { brand, brandSchema, formatAddress, formatPhone, type Brand } from "./brand";

/** Contraste WCAG entre un color #rrggbb y el blanco. */
function contrastWithWhite(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05);
}

/** Ancho y alto leídos de la cabecera de un PNG o un JPEG. */
function imageSize(file: Buffer): { width: number; height: number } {
  if (file.toString("latin1", 1, 4) === "PNG") {
    return { width: file.readUInt32BE(16), height: file.readUInt32BE(20) };
  }
  // JPEG: se recorren los segmentos hasta el que trae las dimensiones (SOF0 a SOF2).
  let at = 2;
  while (![0xc0, 0xc1, 0xc2].includes(file.readUInt8(at + 1))) at += 2 + file.readUInt16BE(at + 2);
  return { width: file.readUInt16BE(at + 7), height: file.readUInt16BE(at + 5) };
}

const withCompactLogo = (change: Partial<Brand["logos"]["compact"]>) => ({
  ...brand,
  logos: { ...brand.logos, compact: { ...brand.logos.compact, ...change } },
});

describe("marca", () => {
  it("cumple el esquema y tiene los datos del cliente", () => {
    expect(brandSchema.safeParse(brand).success).toBe(true);
    expect(brand).toMatchObject({
      name: "SERVIGESTION PROCAMPESTRE",
      legalName: "SERVIGESTIÓN PROCAMPESTRE S.A.S.",
      copyrightHolder: "SERVIGESTIÓN PROCAMPESTRE S.A.S.",
      developer: "Juan Rodríguez",
      slogan: "Solución Integral 360°",
      colors: { primary: "#29795E", accent: "#173250" },
    });
  });

  it.each([
    ["nombre vacío", { ...brand, name: " " }],
    ["sin titular de derechos", { ...brand, copyrightHolder: "" }],
    ["sin servicios", { ...brand, services: [] }],
    ["color inválido", { ...brand, colors: { ...brand.colors, primary: "azul" } }],
    ["logo externo", withCompactLogo({ src: "https://otro.co/logo.png" })],
    ["logo sin texto alternativo", withCompactLogo({ alt: "" })],
    ["logo sin ancho", withCompactLogo({ width: 0 })],
  ])("rechaza: %s", (_case, value) => {
    expect(brandSchema.safeParse(value).success).toBe(false);
  });

  it.each(Object.entries(brand.logos))("el logo %s tiene las dimensiones del archivo", (_v, logo) => {
    const file = readFileSync(`public${logo.src}`);
    expect(imageSize(file)).toEqual({ width: logo.width, height: logo.height });
  });

  it("los colores de marca cumplen contraste AA con texto blanco", () => {
    expect(contrastWithWhite(brand.colors.primary)).toBeGreaterThanOrEqual(4.5);
    expect(contrastWithWhite(brand.colors.accent)).toBeGreaterThanOrEqual(4.5);
  });

  it("el layout carga la fuente de la marca", () => {
    const layout = readFileSync("src/app/layout.tsx", "utf8");
    expect(layout).toContain(`import { ${brand.font.replaceAll(" ", "_")} } from "next/font/google"`);
  });
});

describe("NIT de la marca", () => {
  it("tiene dígito de verificación correcto", () => {
    expect(brand.nit).toBe("902122046-4");
    expect(brandSchema.safeParse({ ...brand, nit: "902122046-5" }).success).toBe(false);
    expect(brandSchema.safeParse({ ...brand, nit: "9021220464" }).success).toBe(false);
  });
});

describe("contacto de la marca", () => {
  it("teléfono y dirección para los comprobantes", () => {
    expect(formatPhone(brand.contact.phone)).toBe("+57 322 894 7812");
    expect(formatAddress(brand.contact.address)).toBe("URB EL EMPEDRADO CS 20, Acacías, Meta, Colombia");
    expect(brand.contact.email).toBe("servigestionprocampestre@gmail.com");
  });

  it("rechaza un correo de contacto inválido", () => {
    for (const email of ["", "servigestion", "a@b"]) {
      expect(brandSchema.safeParse({ ...brand, contact: { ...brand.contact, email } }).success).toBe(false);
    }
  });

  it.each(["3228947812", "+57 322 894 7812", "+5732289478"])("rechaza el teléfono %j", (phone) => {
    expect(brandSchema.safeParse({ ...brand, contact: { ...brand.contact, phone } }).success).toBe(false);
  });
});
