import { describe, expect, it } from "vitest";

import { ADMIN_CONSENT_VERSION, DATA_CONSENT_VERSION } from "./auth";
import { brand, formatPhone } from "./brand";
import { dataPolicy, dataPolicySchema, formatPolicyDate } from "./data-policy";

/** Todo el texto visible de la política y de la casilla. */
const fullText = [
  dataPolicy.authorization.before,
  dataPolicy.authorization.linkText,
  dataPolicy.authorization.after,
  ...dataPolicy.sections.flatMap((s) => [
    s.title,
    ...s.blocks.flatMap((b) => (b.type === "paragraph" ? [b.text] : b.items.map((i) => `${i.label ?? ""} ${i.text}`))),
  ]),
].join("\n");

describe("política de tratamiento de datos", () => {
  it("cumple el esquema", () => {
    expect(dataPolicySchema.safeParse(dataPolicy).success).toBe(true);
    expect(dataPolicy).toMatchObject({ version: "v1", effectiveFrom: "2027-01-01", contactArea: "área de Administración" });
    expect(dataPolicy.sections).toHaveLength(9);
  });

  it.each([
    ["versión sin formato", { ...dataPolicy, version: "1" }],
    ["fecha inválida", { ...dataPolicy, effectiveFrom: "01/01/2027" }],
    ["sin secciones", { ...dataPolicy, sections: [] }],
    ["casilla sin enlace", { ...dataPolicy, authorization: { ...dataPolicy.authorization, linkText: "" } }],
  ])("rechaza: %s", (_case, value) => {
    expect(dataPolicySchema.safeParse(value).success).toBe(false);
  });

  it("acepta una política sin fecha de vigencia (borrador)", () => {
    expect(dataPolicySchema.safeParse({ ...dataPolicy, effectiveFrom: null }).success).toBe(true);
  });

  it("los datos de la empresa salen de la marca", () => {
    const { street, city, department, country } = brand.contact.address;
    for (const value of [
      brand.legalName,
      brand.nit,
      street,
      `${city}, ${department}, ${country}`,
      brand.contact.email,
      formatPhone(brand.contact.phone),
    ]) {
      expect(fullText).toContain(value);
    }
    expect(dataPolicy.authorization.before).toContain(`Autorizo a ${brand.legalName} a tratar`);
    expect(fullText).toContain(`El ${dataPolicy.contactArea} atiende las solicitudes.`);
    expect(fullText).toContain("Esta política rige desde el 1 de enero de 2027. Versión v1.");
  });

  it("las versiones de la autorización incluyen la de la política", () => {
    expect(DATA_CONSENT_VERSION).toBe(`ingreso-politica-${dataPolicy.version}`);
    expect(ADMIN_CONSENT_VERSION).toBe(`administracion-politica-${dataPolicy.version}`);
  });

  it("formatea la fecha sin que la zona horaria la corra", () => {
    expect(formatPolicyDate("2027-01-01")).toBe("1 de enero de 2027");
    expect(formatPolicyDate("2026-12-31")).toBe("31 de diciembre de 2026");
  });
});
