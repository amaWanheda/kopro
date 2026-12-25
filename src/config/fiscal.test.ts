import { describe, expect, it } from "vitest";

import { invoiceIssuerConfig, parseInvoiceIssuer } from "./fiscal";

describe("datos fiscales del emisor", () => {
  it("la configuración del cliente (RUT) está completa", () => {
    const parsed = parseInvoiceIssuer();
    expect(parsed).toMatchObject({
      ok: true,
      issuer: {
        legalName: "SERVIGESTIÓN PROCAMPESTRE S.A.S.",
        nit: "902122046-4",
        personType: "1",
        responsibilities: ["R-99-PN"],
        taxScheme: { id: "01", name: "IVA" },
        address: { municipalityCode: "50006", departmentCode: "50", postalCode: "507001", countryCode: "CO" },
        email: "SERVIGESTIONPROCAMPESTRE@GMAIL.COM",
      },
    });
  });

  it("falla con mensajes claros si falta algo o no cuadra con el DANE", () => {
    const withAddress = (address: Record<string, unknown>) => ({
      ...invoiceIssuerConfig,
      address: { ...(invoiceIssuerConfig.address as object), ...address },
    });
    expect(parseInvoiceIssuer({ ...invoiceIssuerConfig, responsibilities: [] })).toEqual({
      ok: false,
      problems: ["Faltan las responsabilidades fiscales."],
    });
    expect(parseInvoiceIssuer(withAddress({ municipalityCode: "11001" }))).toEqual({
      ok: false,
      problems: ["El municipio no es del departamento indicado (código DANE)."],
    });
    expect(parseInvoiceIssuer(withAddress({ postalCode: "110111" }))).toEqual({
      ok: false,
      problems: ["El código postal no es del departamento indicado."],
    });
    expect(parseInvoiceIssuer({ ...invoiceIssuerConfig, email: "no-es-correo" })).toMatchObject({ ok: false });
  });
});
