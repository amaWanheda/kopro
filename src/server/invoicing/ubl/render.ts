import { DOMImplementation, type Document, type Element, XMLSerializer } from "@xmldom/xmldom";
import Decimal from "decimal.js";

import type { InvoiceIssuer } from "@/config/fiscal";
import { splitNit } from "@/lib/nit";

import type { DianAmbientCode } from "../dian-env";

import {
  CURRENCY,
  CUFE_SCHEME_NAME,
  CUSTOMER_TAX_LEVEL,
  CUSTOMIZATION_STANDARD,
  DIAN_AGENCY,
  DIAN_NIT,
  ID_TYPE,
  INVOICE_SOURCE,
  INVOICE_TYPE_SALE,
  NS,
  OWN_ITEM_STANDARD,
  PARTY_TAX_SCHEME,
  PERSON_TYPE,
  PROFILE_ID,
  UBL_VERSION,
  UNIT_CODE,
  VAT_TAX,
} from "./codes";
import { computeCufe, documentSearchUrl, formatAmount, qrContent, softwareSecurityCode } from "./cufe";

/**
 * XML UBL 2.1 de la factura electrónica de venta, según el Anexo Técnico 1.9 de
 * la DIAN. Función pura: recibe todos los datos ya validados y no toca la base.
 * Sin firma (Fase 2): la firma irá en un segundo `ext:UBLExtension`.
 */

export type UblLine = {
  description: string;
  /** Código propio del concepto (estándar 999). */
  itemCode: string;
  /** Base, IVA y total de la línea, en pesos (total = base + IVA). */
  base: number;
  vat: number;
  total: number;
  /** Tarifa del IVA, `19.00`. */
  vatRatePct: string;
};

export type UblInvoiceInput = {
  ambient: DianAmbientCode;
  software: { id: string; pin: string };
  technicalKey: string;
  resolution: { number: string; validFrom: string; validTo: string; prefix: string; from: number; to: number };
  prefix: string;
  number: number;
  issueDate: string;
  /** Hora de emisión en Colombia con zona: `08:00:00-05:00`. */
  issueTime: string;
  dueDate: string;
  /** Periodo facturado (factura de cuota): primer y último día del mes. */
  period: { start: string; end: string } | null;
  notes: string[];
  issuer: InvoiceIssuer;
  customer: { documentNumber: string; name: string };
  payment: { form: string; meansCode: string };
  lines: UblLine[];
};

export type UblInvoice = { xml: string; cufe: string; qr: string };

/** Tolerancia de los valores monetarios del anexo (5.2.1.1): ±2,00. */
const TOLERANCE = new Decimal(2);

type Child = Element | string | null | undefined | false;

class Builder {
  readonly doc: Document;

  constructor() {
    this.doc = new DOMImplementation().createDocument(NS.invoice, "Invoice", null);
  }

  /** `qname` con prefijo (`cbc:ID`) o sin él (espacio de nombres de la factura). */
  el(qname: string, attrs: Record<string, string | undefined> | null, ...children: Child[]): Element {
    const prefix = qname.includes(":") ? qname.slice(0, qname.indexOf(":")) : null;
    const ns = prefix ? NS[prefix as keyof typeof NS] : NS.invoice;
    const node = this.doc.createElementNS(ns, qname);
    for (const [name, value] of Object.entries(attrs ?? {})) {
      if (value !== undefined) node.setAttribute(name, value);
    }
    for (const child of children) {
      if (child === null || child === undefined || child === false) continue;
      node.appendChild(typeof child === "string" ? this.doc.createTextNode(child) : child);
    }
    return node;
  }

  /** Elemento hoja con texto. */
  t(qname: string, text: string, attrs: Record<string, string | undefined> | null = null): Element {
    return this.el(qname, attrs, text);
  }

  amount(qname: string, pesos: number): Element {
    return this.t(qname, formatAmount(pesos), { currencyID: CURRENCY });
  }
}

/** Sangría de dos espacios, como los ejemplos del anexo (no cambia el contenido de los elementos hoja). */
function indent(doc: Document, node: Element, depth: number): void {
  const elements = Array.from(node.childNodes).filter((c): c is Element => c.nodeType === 1);
  if (elements.length === 0) return;
  for (const child of elements) {
    node.insertBefore(doc.createTextNode(`\n${"  ".repeat(depth + 1)}`), child);
    indent(doc, child, depth + 1);
  }
  node.appendChild(doc.createTextNode(`\n${"  ".repeat(depth)}`));
}

const nitAttrs = (dv: string) => ({ ...DIAN_AGENCY, schemeID: dv, schemeName: ID_TYPE.nit });

/** Comprueba que el IVA cuadre con base × tarifa dentro de la tolerancia del anexo (FAS07 / FAX07). */
function assertVatWithinTolerance(base: number, vat: number, ratePct: string): void {
  const expected = new Decimal(base).times(ratePct).dividedBy(100).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
  if (expected.minus(vat).abs().greaterThan(TOLERANCE)) {
    throw new Error(`El IVA de una línea (${vat}) no cuadra con su base × ${ratePct} % (${expected.toFixed(2)}).`);
  }
}

export function renderInvoiceXml(input: UblInvoiceInput): UblInvoice {
  if (input.lines.length === 0) throw new Error("La factura no tiene líneas.");
  for (const line of input.lines) {
    if (line.base + line.vat !== line.total) throw new Error("Una línea no cumple total = base + IVA.");
    assertVatWithinTolerance(line.base, line.vat, line.vatRatePct);
  }
  const sum = (pick: (l: UblLine) => number) => input.lines.reduce((acc, l) => acc + pick(l), 0);
  const lineExtension = sum((l) => l.base);
  const vat = sum((l) => l.vat);
  const payable = sum((l) => l.total);

  const issuerNit = splitNit(input.issuer.nit);
  const documentId = `${input.prefix}${input.number}`;
  const cufe = computeCufe({
    number: documentId,
    issueDate: input.issueDate,
    issueTime: input.issueTime,
    lineExtension,
    vat,
    inc: 0,
    ica: 0,
    payable,
    issuerNit: issuerNit.number,
    customerId: input.customer.documentNumber,
    technicalKey: input.technicalKey,
    ambient: input.ambient,
  });
  const qr = qrContent({
    number: documentId,
    issueDate: input.issueDate,
    issueTime: input.issueTime,
    issuerNit: issuerNit.number,
    customerId: input.customer.documentNumber,
    lineExtension,
    vat,
    otherTaxes: 0,
    payable,
    cufe,
    ambient: input.ambient,
  });

  const b = new Builder();
  const root = b.doc.documentElement;
  if (!root) throw new Error("No se pudo crear el documento XML.");
  for (const prefix of ["cac", "cbc", "ds", "ext", "sts", "xades", "xades141", "xsi"] as const) {
    root.setAttributeNS("http://www.w3.org/2000/xmlns/", `xmlns:${prefix}`, NS[prefix]);
  }

  const { address } = input.issuer;
  const addressChildren = () => [
    b.t("cbc:ID", address.municipalityCode),
    b.t("cbc:CityName", address.municipalityName),
    b.t("cbc:PostalZone", address.postalCode),
    b.t("cbc:CountrySubentity", address.departmentName),
    b.t("cbc:CountrySubentityCode", address.departmentCode),
    b.el("cac:AddressLine", null, b.t("cbc:Line", address.line)),
    b.el(
      "cac:Country",
      null,
      b.t("cbc:IdentificationCode", address.countryCode),
      b.t("cbc:Name", address.countryName, { languageID: "es" }),
    ),
  ];

  const taxSubtotal = (taxable: number, tax: number, ratePct: string) =>
    b.el(
      "cac:TaxSubtotal",
      null,
      b.amount("cbc:TaxableAmount", taxable),
      b.amount("cbc:TaxAmount", tax),
      b.el(
        "cac:TaxCategory",
        null,
        b.t("cbc:Percent", ratePct),
        b.el("cac:TaxScheme", null, b.t("cbc:ID", VAT_TAX.id), b.t("cbc:Name", VAT_TAX.name)),
      ),
    );

  // Un TaxTotal del IVA con un TaxSubtotal por tarifa (FAS01-FAS04).
  const byRate = new Map<string, { taxable: number; tax: number }>();
  for (const line of input.lines) {
    const acc = byRate.get(line.vatRatePct) ?? { taxable: 0, tax: 0 };
    byRate.set(line.vatRatePct, { taxable: acc.taxable + line.base, tax: acc.tax + line.vat });
  }
  for (const [ratePct, group] of byRate) assertVatWithinTolerance(group.taxable, group.tax, ratePct);

  const customerIdAttrs = { ...DIAN_AGENCY, schemeName: ID_TYPE.citizenshipCard };
  const children: Child[] = [
    b.el(
      "ext:UBLExtensions",
      null,
      b.el(
        "ext:UBLExtension",
        null,
        b.el(
          "ext:ExtensionContent",
          null,
          b.el(
            "sts:DianExtensions",
            null,
            b.el(
              "sts:InvoiceControl",
              null,
              b.t("sts:InvoiceAuthorization", input.resolution.number),
              b.el(
                "sts:AuthorizationPeriod",
                null,
                b.t("cbc:StartDate", input.resolution.validFrom),
                b.t("cbc:EndDate", input.resolution.validTo),
              ),
              b.el(
                "sts:AuthorizedInvoices",
                null,
                b.t("sts:Prefix", input.resolution.prefix),
                b.t("sts:From", String(input.resolution.from)),
                b.t("sts:To", String(input.resolution.to)),
              ),
            ),
            b.el(
              "sts:InvoiceSource",
              null,
              b.t("cbc:IdentificationCode", INVOICE_SOURCE.code, {
                listAgencyID: INVOICE_SOURCE.listAgencyID,
                listAgencyName: INVOICE_SOURCE.listAgencyName,
                listSchemeURI: INVOICE_SOURCE.listSchemeURI,
              }),
            ),
            // Software propio: el proveedor tecnológico es el mismo emisor.
            b.el(
              "sts:SoftwareProvider",
              null,
              b.t("sts:ProviderID", issuerNit.number, nitAttrs(issuerNit.dv)),
              b.t("sts:SoftwareID", input.software.id, { ...DIAN_AGENCY }),
            ),
            b.t("sts:SoftwareSecurityCode", softwareSecurityCode(input.software.id, input.software.pin, documentId), {
              ...DIAN_AGENCY,
            }),
            b.el(
              "sts:AuthorizationProvider",
              null,
              b.t("sts:AuthorizationProviderID", DIAN_NIT.number, nitAttrs(DIAN_NIT.dv)),
            ),
            b.t("sts:QRCode", documentSearchUrl(input.ambient, cufe)),
          ),
        ),
      ),
    ),
    b.t("cbc:UBLVersionID", UBL_VERSION),
    b.t("cbc:CustomizationID", CUSTOMIZATION_STANDARD),
    b.t("cbc:ProfileID", PROFILE_ID),
    b.t("cbc:ProfileExecutionID", input.ambient),
    b.t("cbc:ID", documentId),
    b.t("cbc:UUID", cufe, { schemeID: input.ambient, schemeName: CUFE_SCHEME_NAME }),
    b.t("cbc:IssueDate", input.issueDate),
    b.t("cbc:IssueTime", input.issueTime),
    b.t("cbc:DueDate", input.dueDate),
    b.t("cbc:InvoiceTypeCode", INVOICE_TYPE_SALE),
    ...input.notes.map((note) => b.t("cbc:Note", note)),
    b.t("cbc:DocumentCurrencyCode", CURRENCY),
    b.t("cbc:LineCountNumeric", String(input.lines.length)),
    input.period &&
      b.el("cac:InvoicePeriod", null, b.t("cbc:StartDate", input.period.start), b.t("cbc:EndDate", input.period.end)),
    b.el(
      "cac:AccountingSupplierParty",
      null,
      b.t("cbc:AdditionalAccountID", input.issuer.personType),
      b.el(
        "cac:Party",
        null,
        input.issuer.tradeName && b.el("cac:PartyName", null, b.t("cbc:Name", input.issuer.tradeName)),
        b.el("cac:PhysicalLocation", null, b.el("cac:Address", null, ...addressChildren())),
        b.el(
          "cac:PartyTaxScheme",
          null,
          b.t("cbc:RegistrationName", input.issuer.legalName),
          b.t("cbc:CompanyID", issuerNit.number, nitAttrs(issuerNit.dv)),
          b.t("cbc:TaxLevelCode", input.issuer.responsibilities.join(";")),
          b.el("cac:RegistrationAddress", null, ...addressChildren()),
          b.el("cac:TaxScheme", null, b.t("cbc:ID", input.issuer.taxScheme.id), b.t("cbc:Name", input.issuer.taxScheme.name)),
        ),
        b.el(
          "cac:PartyLegalEntity",
          null,
          b.t("cbc:RegistrationName", input.issuer.legalName),
          b.t("cbc:CompanyID", issuerNit.number, nitAttrs(issuerNit.dv)),
          b.el("cac:CorporateRegistrationScheme", null, b.t("cbc:ID", input.prefix)),
        ),
        input.issuer.email && b.el("cac:Contact", null, b.t("cbc:ElectronicMail", input.issuer.email)),
      ),
    ),
    b.el(
      "cac:AccountingCustomerParty",
      null,
      b.t("cbc:AdditionalAccountID", PERSON_TYPE.natural),
      b.el(
        "cac:Party",
        null,
        b.el(
          "cac:PartyIdentification",
          null,
          b.t("cbc:ID", input.customer.documentNumber, { schemeName: ID_TYPE.citizenshipCard }),
        ),
        b.el(
          "cac:PartyTaxScheme",
          null,
          b.t("cbc:RegistrationName", input.customer.name),
          b.t("cbc:CompanyID", input.customer.documentNumber, customerIdAttrs),
          b.t("cbc:TaxLevelCode", CUSTOMER_TAX_LEVEL),
          b.el(
            "cac:TaxScheme",
            null,
            b.t("cbc:ID", PARTY_TAX_SCHEME.notApplicable.id),
            b.t("cbc:Name", PARTY_TAX_SCHEME.notApplicable.name),
          ),
        ),
        b.el(
          "cac:PartyLegalEntity",
          null,
          b.t("cbc:RegistrationName", input.customer.name),
          b.t("cbc:CompanyID", input.customer.documentNumber, customerIdAttrs),
        ),
      ),
    ),
    b.el(
      "cac:PaymentMeans",
      null,
      b.t("cbc:ID", input.payment.form),
      b.t("cbc:PaymentMeansCode", input.payment.meansCode),
      b.t("cbc:PaymentDueDate", input.dueDate),
    ),
    b.el(
      "cac:TaxTotal",
      null,
      b.amount("cbc:TaxAmount", vat),
      ...[...byRate].map(([ratePct, group]) => taxSubtotal(group.taxable, group.tax, ratePct)),
    ),
    b.el(
      "cac:LegalMonetaryTotal",
      null,
      b.amount("cbc:LineExtensionAmount", lineExtension),
      b.amount("cbc:TaxExclusiveAmount", lineExtension),
      b.amount("cbc:TaxInclusiveAmount", lineExtension + vat),
      b.amount("cbc:PayableAmount", payable),
    ),
    ...input.lines.map((line, index) =>
      b.el(
        "cac:InvoiceLine",
        null,
        b.t("cbc:ID", String(index + 1)),
        b.t("cbc:InvoicedQuantity", "1.00", { unitCode: UNIT_CODE }),
        b.amount("cbc:LineExtensionAmount", line.base),
        b.el("cac:TaxTotal", null, b.amount("cbc:TaxAmount", line.vat), taxSubtotal(line.base, line.vat, line.vatRatePct)),
        b.el(
          "cac:Item",
          null,
          b.t("cbc:Description", line.description),
          b.el(
            "cac:StandardItemIdentification",
            null,
            b.t("cbc:ID", line.itemCode, { schemeID: OWN_ITEM_STANDARD.schemeID, schemeName: OWN_ITEM_STANDARD.schemeName }),
          ),
        ),
        b.el(
          "cac:Price",
          null,
          b.amount("cbc:PriceAmount", line.base),
          b.t("cbc:BaseQuantity", "1.00", { unitCode: UNIT_CODE }),
        ),
      ),
    ),
  ];
  for (const child of children) {
    if (child) root.appendChild(typeof child === "string" ? b.doc.createTextNode(child) : child);
  }
  indent(b.doc, root, 0);

  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n${new XMLSerializer().serializeToString(b.doc)}\n`;
  return { xml, cufe, qr };
}
