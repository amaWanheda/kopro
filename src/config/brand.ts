import { z } from "zod";

import { isValidNit } from "../lib/nit";

const hexColor = z.string().regex(/^#[0-9a-f]{6}$/i, "El color debe ser hexadecimal (#rrggbb).");

const logoSchema = z.object({
  src: z.string().regex(/^\/[\w./-]+\.(jpe?g|png|webp|avif)$/i, "Ruta dentro de public/."),
  alt: z.string().trim().min(1),
  /** Dimensiones reales del archivo, en píxeles (una prueba las comprueba). */
  width: z.int().positive(),
  height: z.int().positive(),
});

export const brandSchema = z.object({
  /** Nombre comercial: el que ve el usuario. */
  name: z.string().trim().min(1),
  /** Razón social. */
  legalName: z.string().trim().min(1),
  /** NIT con dígito de verificación (`902122046-4`), según el RUT. */
  nit: z.string().refine(isValidNit, "NIT inválido: número y dígito de verificación, p. ej. 902122046-4."),
  /** Datos de contacto públicos de la empresa (comprobantes). */
  contact: z.object({
    /** Teléfono en formato internacional, sin espacios: `+573228947812`. */
    phone: z.string().regex(/^\+57\d{10}$/, "Teléfono en formato +57 seguido de 10 dígitos."),
    /** Correo público de contacto (política de datos y solicitudes de los titulares). */
    email: z.email("Correo de contacto inválido."),
    address: z.object({
      street: z.string().trim().min(1),
      city: z.string().trim().min(1),
      department: z.string().trim().min(1),
      country: z.string().trim().min(1),
    }),
  }),
  /** Titular de los derechos, para el pie de página. */
  copyrightHolder: z.string().trim().min(1),
  /** Crédito de desarrollo, para el pie de página. */
  developer: z.string().trim().min(1),
  slogan: z.string().trim().min(1),
  services: z.array(z.string().trim().min(1)).min(1),
  logos: z.object({
    /** Con lema y servicios, sobre fondo blanco: pantallas de ingreso. */
    full: logoSchema,
    /** Fondo transparente: dentro de los portales y para los íconos. */
    compact: logoSchema,
  }),
  colors: z.object({ primary: hexColor, accent: hexColor }),
  /**
   * next/font exige escribir la fuente como literal en `src/app/layout.tsx`:
   * si cambia aquí, cámbiala también allá (una prueba lo comprueba).
   */
  font: z.string().trim().min(1),
  /**
   * Archivos TTF de la fuente para los PDF (facturas y notas crédito), relativos a
   * la raíz del proyecto: regular (400), seminegrita (600) y extranegrita (800).
   */
  pdfFonts: z.object({
    regular: z.string().regex(/^src\/assets\/fonts\/[\w./-]+\.ttf$/),
    semibold: z.string().regex(/^src\/assets\/fonts\/[\w./-]+\.ttf$/),
    extrabold: z.string().regex(/^src\/assets\/fonts\/[\w./-]+\.ttf$/),
  }),
  /** Nombre del software de facturación (software propio) para la representación gráfica. */
  softwareName: z.string().trim().min(1),
});

export type Brand = z.infer<typeof brandSchema>;
export type LogoVariant = keyof Brand["logos"];

/**
 * Única fuente de la marca. Los colores llegan al tema como `--brand-primary` y
 * `--brand-accent` (ver `layout.tsx` y `globals.css`). Los íconos de `public/icons`
 * y de `src/app` son imágenes generadas a partir de `logos.compact`: si cambia, hay que rehacerlos.
 */
export const brand: Brand = brandSchema.parse({
  name: "SERVIGESTION PROCAMPESTRE",
  legalName: "SERVIGESTIÓN PROCAMPESTRE S.A.S.",
  nit: "902122046-4",
  contact: {
    phone: "+573228947812",
    email: "servigestionprocampestre@gmail.com",
    address: { street: "URB EL EMPEDRADO CS 20", city: "Acacías", department: "Meta", country: "Colombia" },
  },
  copyrightHolder: "SERVIGESTIÓN PROCAMPESTRE S.A.S.",
  developer: "Juan Rodríguez",
  slogan: "Solución Integral 360°",
  services: ["Inmobiliaria", "Administración", "Mantenimiento", "Gestión Tributaria"],
  logos: {
    full: {
      src: "/brand/logo-completo.png",
      alt: "SERVIGESTION PROCAMPESTRE, Solución Integral 360°",
      width: 1581,
      height: 604,
    },
    compact: {
      src: "/brand/logo.png",
      alt: "SERVIGESTION PROCAMPESTRE",
      width: 433,
      height: 411,
    },
  },
  colors: { primary: "#29795E", accent: "#173250" },
  font: "Montserrat",
  pdfFonts: {
    regular: "src/assets/fonts/montserrat/Montserrat-Regular.ttf",
    semibold: "src/assets/fonts/montserrat/Montserrat-SemiBold.ttf",
    extrabold: "src/assets/fonts/montserrat/Montserrat-ExtraBold.ttf",
  },
  softwareName: "Kopro",
});

/** `+573228947812` → `+57 322 894 7812`. */
export function formatPhone(phone: string): string {
  const m = /^\+57(\d{3})(\d{3})(\d{4})$/.exec(phone);
  return m ? `+57 ${m[1]} ${m[2]} ${m[3]}` : phone;
}

/** `URB EL EMPEDRADO CS 20, Acacías, Meta, Colombia`. */
export function formatAddress(address: Brand["contact"]["address"]): string {
  return [address.street, address.city, address.department, address.country].join(", ");
}
