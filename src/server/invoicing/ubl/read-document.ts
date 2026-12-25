import { DOMParser, type Element } from "@xmldom/xmldom";

import { NS } from "./codes";

/**
 * Lee del XML firmado de una factura o nota crédito lo que muestra su
 * representación gráfica. El anexo 1.9 (11.7) dice que la representación es «una
 * imagen» del XML: todo sale de aquí, nada se recalcula ni se vuelve a leer de la
 * base (tampoco la cédula, que ya va en el XML y no hay que descifrar otra vez).
 * Los valores llegan como en el XML (`1500000.00`) y se convierten a pesos enteros.
 */

export type DocumentParty = {
  name: string;
  tradeName: string | null;
  /** Número de identificación sin DV. */
  idNumber: string;
  /** DV del NIT (solo el emisor). */
  dv: string | null;
  /** Tipo de documento (lista 13.2.1): 31 NIT, 13 cédula. */
  idType: string | null;
  taxLevelCode: string;
  taxSchemeName: string;
  address: string | null;
  email: string | null;
};

export type DocumentLineView = {
  id: string;
  description: string;
  itemCode: string;
  base: number;
  vat: number;
  vatRatePct: string;
  total: number;
};

export type SignedDocumentView = {
  kind: "invoice" | "credit_note";
  /** ProfileExecutionID: 1 producción, 2 habilitación (pruebas). */
  ambient: string;
  /** Prefijo + número. */
  number: string;
  /** CUFE (factura) o CUDE (nota crédito). */
  uuid: string;
  uuidSchemeName: string;
  issueDate: string;
  /** `HH:mm:ss-05:00`. */
  issueTime: string;
  dueDate: string | null;
  notes: string[];
  supplier: DocumentParty;
  customer: DocumentParty;
  payment: { formCode: string; meansCode: string; dueDate: string | null };
  /** Solo factura (sts:InvoiceControl). */
  resolution: { number: string; validFrom: string; validTo: string; prefix: string; from: string; to: string } | null;
  /** Solo nota crédito. */
  correction: { code: string; description: string } | null;
  billingReference: { number: string; cufe: string; issueDate: string } | null;
  lines: DocumentLineView[];
  totals: { lineExtension: number; vat: number; payable: number };
  /** URL de consulta de la DIAN (`sts:QRCode`). */
  qrUrl: string;
  /** Contenido del código QR de la representación gráfica (anexo 11.7). */
  qrContent: string;
  softwareProviderId: string;
};

const childElements = (node: Element): Element[] =>
  Array.from(node.childNodes).filter((c): c is Element => c.nodeType === 1);

function child(node: Element | undefined, ns: string, name: string): Element | undefined {
  return node ? childElements(node).find((c) => c.namespaceURI === ns && c.localName === name) : undefined;
}

function children(node: Element | undefined, ns: string, name: string): Element[] {
  return node ? childElements(node).filter((c) => c.namespaceURI === ns && c.localName === name) : [];
}

type Step = readonly [keyof typeof NS, string];

function at(node: Element | undefined, ...steps: Step[]): Element | undefined {
  let current = node;
  for (const [prefix, name] of steps) current = child(current, NS[prefix], name);
  return current;
}

function text(node: Element | undefined): string | null {
  const value = node?.textContent?.trim();
  return value ? value : null;
}

function required(node: Element | undefined, what: string): string {
  const value = text(node);
  if (value === null) throw new Error(`El XML firmado no trae ${what}.`);
  return value;
}

/** `1500000.00` → 1500000. Los documentos de Kopro siempre llevan pesos enteros. */
function pesos(node: Element | undefined, what: string): number {
  const value = required(node, what);
  const match = /^(\d+)\.00$/.exec(value);
  if (!match?.[1]) throw new Error(`Valor no entero en ${what}.`);
  return Number(match[1]);
}

function party(partyNode: Element | undefined, who: string): DocumentParty {
  const taxScheme = at(partyNode, ["cac", "PartyTaxScheme"]);
  const companyId = at(taxScheme, ["cbc", "CompanyID"]);
  const address = at(taxScheme, ["cac", "RegistrationAddress"]) ?? at(partyNode, ["cac", "PhysicalLocation"], ["cac", "Address"]);
  const addressText = address
    ? [text(at(address, ["cac", "AddressLine"], ["cbc", "Line"])), text(at(address, ["cbc", "CityName"])), text(at(address, ["cbc", "CountrySubentity"]))]
        .filter((part): part is string => part !== null)
        .join(", ")
    : "";
  return {
    name: required(at(taxScheme, ["cbc", "RegistrationName"]), `el nombre del ${who}`),
    tradeName: text(at(partyNode, ["cac", "PartyName"], ["cbc", "Name"])),
    idNumber: required(companyId, `la identificación del ${who}`),
    dv: companyId?.getAttribute("schemeID") || null,
    idType: companyId?.getAttribute("schemeName") || null,
    taxLevelCode: required(at(taxScheme, ["cbc", "TaxLevelCode"]), `las responsabilidades del ${who}`),
    taxSchemeName: required(at(taxScheme, ["cac", "TaxScheme"], ["cbc", "Name"]), `el tributo del ${who}`),
    address: addressText || null,
    email: text(at(partyNode, ["cac", "Contact"], ["cbc", "ElectronicMail"])),
  };
}

export function readSignedDocument(xml: string): SignedDocumentView {
  const root = new DOMParser().parseFromString(xml, "text/xml").documentElement;
  if (!root) throw new Error("El XML firmado no es válido.");
  const isInvoice = root.namespaceURI === NS.invoice && root.localName === "Invoice";
  const isCreditNote = root.namespaceURI === NS.creditNote && root.localName === "CreditNote";
  if (!isInvoice && !isCreditNote) throw new Error("El XML no es una factura ni una nota crédito.");

  const dian = at(root, ["ext", "UBLExtensions"], ["ext", "UBLExtension"], ["ext", "ExtensionContent"], ["sts", "DianExtensions"]);
  const control = at(dian, ["sts", "InvoiceControl"]);
  const uuidNode = at(root, ["cbc", "UUID"]);
  const lineName = isInvoice ? "InvoiceLine" : "CreditNoteLine";
  const monetary = at(root, ["cac", "LegalMonetaryTotal"]);
  const payment = at(root, ["cac", "PaymentMeans"]);
  const discrepancy = at(root, ["cac", "DiscrepancyResponse"]);
  const reference = at(root, ["cac", "BillingReference"], ["cac", "InvoiceDocumentReference"]);
  const supplierNode = at(root, ["cac", "AccountingSupplierParty"], ["cac", "Party"]);
  const customerNode = at(root, ["cac", "AccountingCustomerParty"], ["cac", "Party"]);
  // El IVA es el único tributo de Kopro: «otros impuestos» del QR siempre en cero.
  const vatTotal = children(root, NS.cac, "TaxTotal").find(
    (t) => text(at(t, ["cac", "TaxSubtotal"], ["cac", "TaxCategory"], ["cac", "TaxScheme"], ["cbc", "ID"])) === "01",
  );

  const view: Omit<SignedDocumentView, "qrContent"> = {
    kind: isInvoice ? "invoice" : "credit_note",
    ambient: required(at(root, ["cbc", "ProfileExecutionID"]), "el ambiente"),
    number: required(at(root, ["cbc", "ID"]), "el número"),
    uuid: required(uuidNode, "el CUFE o CUDE"),
    uuidSchemeName: uuidNode?.getAttribute("schemeName") ?? "",
    issueDate: required(at(root, ["cbc", "IssueDate"]), "la fecha de emisión"),
    issueTime: required(at(root, ["cbc", "IssueTime"]), "la hora de emisión"),
    dueDate: text(at(root, ["cbc", "DueDate"])),
    notes: children(root, NS.cbc, "Note").map((n) => text(n)).filter((n): n is string => n !== null),
    supplier: party(supplierNode, "emisor"),
    customer: party(customerNode, "adquiriente"),
    payment: {
      formCode: required(at(payment, ["cbc", "ID"]), "la forma de pago"),
      meansCode: required(at(payment, ["cbc", "PaymentMeansCode"]), "el medio de pago"),
      dueDate: text(at(payment, ["cbc", "PaymentDueDate"])),
    },
    resolution: control
      ? {
          number: required(at(control, ["sts", "InvoiceAuthorization"]), "la resolución"),
          validFrom: required(at(control, ["sts", "AuthorizationPeriod"], ["cbc", "StartDate"]), "el inicio de la resolución"),
          validTo: required(at(control, ["sts", "AuthorizationPeriod"], ["cbc", "EndDate"]), "el fin de la resolución"),
          prefix: text(at(control, ["sts", "AuthorizedInvoices"], ["sts", "Prefix"])) ?? "",
          from: required(at(control, ["sts", "AuthorizedInvoices"], ["sts", "From"]), "el rango autorizado"),
          to: required(at(control, ["sts", "AuthorizedInvoices"], ["sts", "To"]), "el rango autorizado"),
        }
      : null,
    correction: discrepancy
      ? {
          code: required(at(discrepancy, ["cbc", "ResponseCode"]), "el concepto de corrección"),
          description: required(at(discrepancy, ["cbc", "Description"]), "la descripción de la corrección"),
        }
      : null,
    billingReference: reference
      ? {
          number: required(at(reference, ["cbc", "ID"]), "la factura referenciada"),
          cufe: required(at(reference, ["cbc", "UUID"]), "el CUFE de la factura referenciada"),
          issueDate: required(at(reference, ["cbc", "IssueDate"]), "la fecha de la factura referenciada"),
        }
      : null,
    lines: children(root, NS.cac, lineName).map((line) => {
      const base = pesos(at(line, ["cbc", "LineExtensionAmount"]), "la base de una línea");
      const vat = pesos(at(line, ["cac", "TaxTotal"], ["cbc", "TaxAmount"]), "el IVA de una línea");
      return {
        id: required(at(line, ["cbc", "ID"]), "el número de una línea"),
        description: required(at(line, ["cac", "Item"], ["cbc", "Description"]), "la descripción de una línea"),
        itemCode: text(at(line, ["cac", "Item"], ["cac", "StandardItemIdentification"], ["cbc", "ID"])) ?? "",
        base,
        vat,
        vatRatePct: required(
          at(line, ["cac", "TaxTotal"], ["cac", "TaxSubtotal"], ["cac", "TaxCategory"], ["cbc", "Percent"]),
          "la tarifa de una línea",
        ),
        total: base + vat,
      };
    }),
    totals: {
      lineExtension: pesos(at(monetary, ["cbc", "LineExtensionAmount"]), "el subtotal"),
      vat: vatTotal ? pesos(at(vatTotal, ["cbc", "TaxAmount"]), "el IVA") : 0,
      payable: pesos(at(monetary, ["cbc", "PayableAmount"]), "el total"),
    },
    qrUrl: required(at(dian, ["sts", "QRCode"]), "la URL del QR"),
    softwareProviderId: required(at(dian, ["sts", "SoftwareProvider"], ["sts", "ProviderID"]), "el proveedor del software"),
  };

  const amount = (value: number) => `${value}.00`;
  // Anexo 11.7: campos en este orden; valores sin separadores de miles ni símbolo.
  const qrContent = [
    `NumFac: ${view.number}`,
    `FecFac: ${view.issueDate}`,
    `HorFac: ${view.issueTime}`,
    `NitFac: ${view.supplier.idNumber}`,
    `DocAdq: ${view.customer.idNumber}`,
    `ValFac: ${amount(view.totals.lineExtension)}`,
    `ValIva: ${amount(view.totals.vat)}`,
    `ValOtroIm: ${amount(0)}`,
    `ValTolFac: ${amount(view.totals.payable)}`,
    `${isInvoice ? "CUFE" : "CUDE"}: ${view.uuid}`,
    view.qrUrl,
  ].join("\n");
  return { ...view, qrContent };
}
