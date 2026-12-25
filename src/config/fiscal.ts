import { z } from "zod";

import { isValidNit } from "../lib/nit";

import { brand } from "./brand";

/**
 * Datos fiscales del emisor de la facturación electrónica (el cliente), según
 * su RUT. Van aparte del código, junto a la marca, para cambiarlos por cliente.
 *
 * Los códigos siguen las listas del Anexo Técnico de Factura Electrónica de
 * Venta 1.9 de la DIAN (Resolución 000165 de 2023): tipo de organización
 * (13.2.3), responsabilidades fiscales (13.2.6.1), tributos (13.2.6.2),
 * municipios y departamentos (DANE) y códigos postales.
 *
 * `parseInvoiceIssuer` valida estos datos al crear un borrador o el XML: si falta
 * algo, falla ahí, sin afectar el resto de la app.
 *
 * Las claves y el certificado de la DIAN NO van aquí ni en la base: van en las
 * variables de entorno `DIAN_*` (ver `src/server/invoicing/dian-env.ts`).
 */

/** Responsabilidades fiscales (casilla 53 del RUT): `O-13`, `O-15`, `O-23`, `O-47` o `R-99-PN`. */
const responsibilityCode = z.enum(["O-13", "O-15", "O-23", "O-47", "R-99-PN"], "Código de responsabilidad inválido (O-13, O-15, O-23, O-47 o R-99-PN).");

export const invoiceIssuerSchema = z.object({
  /** Razón social, igual que en el RUT. */
  legalName: z.string().trim().min(1, "Falta la razón social."),
  /** Nombre comercial (opcional en el anexo, `cac:PartyName`). */
  tradeName: z.string().trim().min(1).optional(),
  /** NIT con dígito de verificación (`902122046-4`). */
  nit: z.string().refine(isValidNit, "Falta el NIT con su dígito de verificación, o no es válido."),
  /** Tipo de organización (lista 13.2.3): 1 persona jurídica, 2 persona natural. */
  personType: z.enum(["1", "2"], "Falta el tipo de persona (1 jurídica, 2 natural)."),
  responsibilities: z.array(responsibilityCode).min(1, "Faltan las responsabilidades fiscales."),
  /** Tributo del emisor (lista 13.2.6.2). */
  taxScheme: z.object({
    id: z.enum(["01", "04", "ZA", "ZZ"], "Falta el código del tributo (01, 04, ZA o ZZ)."),
    name: z.string().trim().min(1, "Falta el nombre del tributo."),
  }),
  address: z.object({
    /** Dirección fiscal del RUT. */
    line: z.string().trim().min(1, "Falta la dirección fiscal."),
    /** Código DANE del municipio (5 dígitos). */
    municipalityCode: z.string().regex(/^\d{5}$/, "Falta el código DANE del municipio (5 dígitos)."),
    municipalityName: z.string().trim().min(1, "Falta el nombre del municipio."),
    /** Código DANE del departamento (2 dígitos): los dos primeros del municipio. */
    departmentCode: z.string().regex(/^\d{2}$/, "Falta el código DANE del departamento (2 dígitos)."),
    departmentName: z.string().trim().min(1, "Falta el nombre del departamento."),
    /** Código postal (6 dígitos, lista de códigos postales del anexo). */
    postalCode: z.string().regex(/^\d{6}$/, "Falta el código postal (6 dígitos)."),
    /** ISO 3166-1 alfa-2. */
    countryCode: z.literal("CO", "El país del emisor debe ser CO."),
    countryName: z.literal("Colombia", "El nombre del país debe ser Colombia."),
  }),
  /**
   * Prefijo de las notas crédito (CAD05: prefijo + consecutivo, sin resolución de
   * numeración). Hasta 4 letras mayúsculas o dígitos; distinto del de las facturas.
   */
  creditNotePrefix: z.string().regex(/^[A-Z0-9]{1,4}$/, "Falta el prefijo de las notas crédito (1 a 4 letras mayúsculas o dígitos)."),
  /** Correo del RUT (opcional en el anexo, `cac:Contact`). Vacío: no se envía. */
  email: z.email("El correo del emisor no es válido.").optional(),
});

export type InvoiceIssuer = z.infer<typeof invoiceIssuerSchema>;

/** Datos del RUT de SERVIGESTIÓN PROCAMPESTRE S.A.S. */
export const invoiceIssuerConfig: Record<keyof InvoiceIssuer, unknown> = {
  legalName: brand.legalName,
  tradeName: undefined,
  nit: brand.nit,
  personType: "1",
  responsibilities: ["R-99-PN"],
  taxScheme: { id: "01", name: "IVA" },
  address: {
    line: "URB EL EMPEDRADO CS 20",
    municipalityCode: "50006",
    municipalityName: "Acacías",
    departmentCode: "50",
    departmentName: "Meta",
    postalCode: "507001",
    countryCode: "CO",
    countryName: "Colombia",
  },
  creditNotePrefix: "NC",
  // El del RUT: va en el contacto del emisor del XML (cac:Contact/cbc:ElectronicMail).
  email: "SERVIGESTIONPROCAMPESTRE@GMAIL.COM",
};

/** Resultado de validar los datos fiscales: los mensajes no llevan datos personales. */
export function parseInvoiceIssuer(
  raw: unknown = invoiceIssuerConfig,
): { ok: true; issuer: InvoiceIssuer } | { ok: false; problems: string[] } {
  const parsed = invoiceIssuerSchema.safeParse(raw);
  if (parsed.success) {
    const { address } = parsed.data;
    if (!address.municipalityCode.startsWith(address.departmentCode)) {
      return { ok: false, problems: ["El municipio no es del departamento indicado (código DANE)."] };
    }
    if (!address.postalCode.startsWith(address.departmentCode)) {
      return { ok: false, problems: ["El código postal no es del departamento indicado."] };
    }
    return { ok: true, issuer: parsed.data };
  }
  return { ok: false, problems: [...new Set(parsed.error.issues.map((i) => i.message))] };
}
