import { describe, expect, it } from "vitest";

import { computeCude, computeCufe, cudeSource, cufeSource, documentSearchUrl, formatAmount, qrContent, softwareSecurityCode } from "./cufe";

/** Ejemplo del numeral 11.2 del Anexo Técnico 1.9, con su resultado. */
const ANNEX_EXAMPLE = {
  number: "323200000129",
  issueDate: "2019-01-16",
  issueTime: "10:53:10-05:00",
  lineExtension: 1_500_000,
  vat: 285_000,
  inc: 0,
  ica: 0,
  payable: 1_785_000,
  issuerNit: "700085371",
  customerId: "800199436",
  technicalKey: "693ff6f2a553c3646a063436fd4dd9ded0311471",
  ambient: "1",
} as const;

describe("CUFE", () => {
  it("reproduce el ejemplo del anexo (cadena y SHA-384)", () => {
    expect(cufeSource(ANNEX_EXAMPLE)).toBe(
      "3232000001292019-01-1610:53:10-05:001500000.0001285000.00040.00030.001785000.00700085371800199436693ff6f2a553c3646a063436fd4dd9ded03114711",
    );
    expect(computeCufe(ANNEX_EXAMPLE)).toBe(
      "8bb918b19ba22a694f1da11c643b5e9de39adf60311cf179179e9b33381030bcd4c3c3f156c506ed5908f9276f5bd9b4",
    );
  });

  it("cambia con el ambiente y con cualquier valor", () => {
    const base = computeCufe(ANNEX_EXAMPLE);
    expect(computeCufe({ ...ANNEX_EXAMPLE, ambient: "2" })).not.toBe(base);
    expect(computeCufe({ ...ANNEX_EXAMPLE, payable: 1_785_001 })).not.toBe(base);
    expect(base).toMatch(/^[0-9a-f]{96}$/);
  });

  it("montos enteros con dos decimales, sin separadores; nada de negativos ni fracciones", () => {
    expect(formatAmount(0)).toBe("0.00");
    expect(formatAmount(348_000)).toBe("348000.00");
    expect(formatAmount(9_007_199_254_740_991)).toBe("9007199254740991.00");
    expect(() => formatAmount(-1)).toThrow();
    expect(() => formatAmount(1.5)).toThrow();
  });
});

describe("SoftwareSecurityCode", () => {
  it("es SHA-384(Id del software + PIN + número del documento)", () => {
    // Valor calculado aparte con `openssl dgst -sha384`.
    expect(softwareSecurityCode("56f2ae4e-9812-4fad-9255-08fcfcd5ccb0", "12345", "SETP990000002")).toBe(
      "37da422de9e8cffaac4951e52b84c22d0cd8b8e2952a71a52353571dc44689f13efde66f666d7a11e8843a50c3d7f7c4",
    );
  });
});

describe("QR y URL de consulta", () => {
  const cufe = "8bb918b19ba22a694f1da11c643b5e9de39adf60311cf179179e9b33381030bcd4c3c3f156c506ed5908f9276f5bd9b4";

  it("URL de consulta por ambiente (11.7.1)", () => {
    expect(documentSearchUrl("1", cufe)).toBe(`https://catalogo-vpfe.dian.gov.co/document/searchqr?documentkey=${cufe}`);
    expect(documentSearchUrl("2", cufe)).toBe(`https://catalogo-vpfe-hab.dian.gov.co/document/searchqr?documentkey=${cufe}`);
  });

  it("contenido del QR en el orden y formato del anexo (11.7)", () => {
    expect(
      qrContent({
        number: "323200000129",
        issueDate: "2019-01-16",
        issueTime: "10:53:10-05:00",
        issuerNit: "700085371",
        customerId: "800199436",
        lineExtension: 1_500_000,
        vat: 285_000,
        otherTaxes: 0,
        payable: 1_785_000,
        cufe,
        ambient: "1",
      }),
    ).toBe(
      [
        "NumFac: 323200000129",
        "FecFac: 2019-01-16",
        "HorFac: 10:53:10-05:00",
        "NitFac: 700085371",
        "DocAdq: 800199436",
        "ValFac: 1500000.00",
        "ValIva: 285000.00",
        "ValOtroIm: 0.00",
        "ValTolFac: 1785000.00",
        `CUFE: ${cufe}`,
        `https://catalogo-vpfe.dian.gov.co/document/searchqr?documentkey=${cufe}`,
      ].join("\n"),
    );
  });
});

/** Ejemplo del numeral 11.4.3 del Anexo Técnico 1.9 (CUDE de la nota crédito), con su resultado. */
const ANNEX_CUDE_EXAMPLE = {
  number: "8110007871",
  issueDate: "2019-01-12",
  issueTime: "07:00:00-05:00",
  lineExtension: 5_000,
  vat: 950,
  inc: 0,
  ica: 0,
  payable: 5_950,
  issuerNit: "900373076",
  customerId: "8355990",
  softwarePin: "12301",
  ambient: "1",
} as const;

describe("CUDE de la nota crédito", () => {
  it("reproduce el ejemplo del anexo (cadena y SHA-384), con el PIN del software y no la clave técnica", () => {
    expect(cudeSource(ANNEX_CUDE_EXAMPLE)).toBe(
      "81100078712019-01-1207:00:00-05:005000.0001950.00040.00030.005950.009003730768355990123011",
    );
    expect(computeCude(ANNEX_CUDE_EXAMPLE)).toBe(
      "907e4444decc9e59c160a2fb3b6659b33dc5b632a5008922b9a62f83f757b1c448e47f5867f2b50dbdb96f48c7681168",
    );
  });

  it("cambia con el ambiente, el PIN y cualquier valor", () => {
    const base = computeCude(ANNEX_CUDE_EXAMPLE);
    expect(computeCude({ ...ANNEX_CUDE_EXAMPLE, ambient: "2" })).not.toBe(base);
    expect(computeCude({ ...ANNEX_CUDE_EXAMPLE, softwarePin: "12302" })).not.toBe(base);
    expect(computeCude({ ...ANNEX_CUDE_EXAMPLE, vat: 951 })).not.toBe(base);
  });
});
