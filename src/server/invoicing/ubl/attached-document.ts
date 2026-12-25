import { DOMParser, type Element } from "@xmldom/xmldom";

import type { DianAmbientCode } from "../dian-env";

import { ATTACHED_DOCUMENT, CUDE_SCHEME_NAME, CUFE_SCHEME_NAME, NS, UBL_VERSION } from "./codes";
import { type Builder, newDocument, serialize } from "./render";

/**
 * AttachedDocument (contenedor electrónico, anexo 1.9, numeral 6.4, AE01-AE55):
 * el XML firmado de la factura o la nota crédito y el ApplicationResponse con
 * que la DIAN lo validó, para entregarlos al adquiriente. Función pura: recibe
 * los dos XML ya guardados y no toca la base. Sin firma: la firma va en su único
 * `ext:UBLExtension` (`signUblXml`).
 *
 * El emisor (SenderParty) y el adquiriente (ReceiverParty) se copian del XML
 * firmado (su `cac:PartyTaxScheme`, con los elementos de AE10-AE20 y
 * AE22-AE32), para que el contenedor diga exactamente lo mismo que el documento.
 */

export type AttachedDocumentInput = {
  ambient: DianAmbientCode;
  /** AE04b: consecutivo propio del contenedor (el del nombre del archivo `ad…`). */
  id: string;
  /** AE05-AE06: fecha y hora de generación del contenedor, en Colombia. */
  issueDate: string;
  issueTime: string;
  /** XML firmado de la factura o la nota crédito, tal como se envió a la DIAN. */
  documentXml: string;
  /** ApplicationResponse de la DIAN que lo validó. */
  applicationResponseXml: string;
};

export type AttachedDocument = {
  xml: string;
  /** ID del documento contenido (prefijo + número): AE08a y AE41. */
  parentDocumentId: string;
};

const CDATA_END = "]]>";

function parse(xml: string, what: string) {
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const root = doc.documentElement;
  if (!root) throw new Error(`${what}: XML no válido.`);
  return root;
}

const childElements = (node: Element): Element[] =>
  Array.from(node.childNodes).filter((c): c is Element => c.nodeType === 1);

/** Primer hijo directo `ns:name`. */
function child(node: Element | undefined, ns: string, name: string): Element | undefined {
  return node ? childElements(node).find((c) => c.namespaceURI === ns && c.localName === name) : undefined;
}

function path(node: Element, steps: readonly (readonly [string, string])[]): Element | undefined {
  let current: Element | undefined = node;
  for (const [ns, name] of steps) current = child(current, ns, name);
  return current;
}

function requiredText(node: Element | undefined, what: string): string {
  const text = node?.textContent?.trim();
  if (!text) throw new Error(`Falta ${what} para el AttachedDocument.`);
  return text;
}

const cac = (name: string) => [NS.cac, name] as const;
const cbc = (name: string) => [NS.cbc, name] as const;

/** `cac:PartyTaxScheme` del contenedor con los elementos del anexo, copiados del documento. */
function partyTaxScheme(b: Builder, source: Element | undefined, who: string): Element {
  if (!source) throw new Error(`Falta el grupo tributario del ${who} en el documento.`);
  const copy = (name: string): Element => {
    const original = child(source, NS.cbc, name);
    const element = b.t(`cbc:${name}`, requiredText(original, `${name} del ${who}`));
    for (const attr of Array.from(original?.attributes ?? [])) element.setAttribute(attr.name, attr.value);
    return element;
  };
  const scheme = child(source, NS.cac, "TaxScheme");
  return b.el(
    "cac:PartyTaxScheme",
    null,
    copy("RegistrationName"),
    copy("CompanyID"),
    copy("TaxLevelCode"),
    b.el(
      "cac:TaxScheme",
      null,
      b.t("cbc:ID", requiredText(child(scheme, NS.cbc, "ID"), `tributo del ${who}`)),
      b.t("cbc:Name", requiredText(child(scheme, NS.cbc, "Name"), `nombre del tributo del ${who}`)),
    ),
  );
}

/** Contenido CDATA (AE37, AE50): el XML tal cual. */
function cdata(b: Builder, xml: string): Element {
  if (xml.includes(CDATA_END)) throw new Error("El XML contiene «]]>»: no se puede incluir en el contenedor.");
  const description = b.el("cbc:Description", null);
  description.appendChild(b.doc.createCDATASection(xml));
  return description;
}

function externalReference(b: Builder, xml: string): Element {
  return b.el(
    "cac:Attachment",
    null,
    b.el(
      "cac:ExternalReference",
      null,
      b.t("cbc:MimeCode", ATTACHED_DOCUMENT.mimeCode),
      b.t("cbc:EncodingCode", ATTACHED_DOCUMENT.encodingCode),
      cdata(b, xml),
    ),
  );
}

export function renderAttachedDocument(input: AttachedDocumentInput): AttachedDocument {
  const document = parse(input.documentXml, "Documento");
  const isInvoice = document.namespaceURI === NS.invoice && document.localName === "Invoice";
  const isCreditNote = document.namespaceURI === NS.creditNote && document.localName === "CreditNote";
  if (!isInvoice && !isCreditNote) throw new Error("El contenedor solo admite una factura o una nota crédito.");
  const parentDocumentId = requiredText(child(document, NS.cbc, "ID"), "el número del documento");
  const uuid = requiredText(child(document, NS.cbc, "UUID"), "el CUFE o CUDE del documento");
  const supplier = path(document, [cac("AccountingSupplierParty"), cac("Party"), cac("PartyTaxScheme")]);
  const customer = path(document, [cac("AccountingCustomerParty"), cac("Party"), cac("PartyTaxScheme")]);

  const response = parse(input.applicationResponseXml, "ApplicationResponse");
  if (response.localName !== "ApplicationResponse") throw new Error("La respuesta de la DIAN no es un ApplicationResponse.");
  const responseDate = requiredText(child(response, NS.cbc, "IssueDate"), "la fecha de la respuesta de la DIAN");
  const responseTime = requiredText(child(response, NS.cbc, "IssueTime"), "la hora de la respuesta de la DIAN");
  const resultCode = requiredText(
    path(response, [cac("DocumentResponse"), cac("Response"), cbc("ResponseCode")]),
    "el código de la respuesta de la DIAN",
  );
  // AE05: el contenedor no puede ser anterior a lo que contiene.
  const documentDate = requiredText(child(document, NS.cbc, "IssueDate"), "la fecha del documento");
  if (input.issueDate < documentDate || input.issueDate < responseDate) {
    throw new Error("La fecha del contenedor no puede ser anterior a la del documento ni a la de la respuesta de la DIAN.");
  }

  const { b, root } = newDocument(NS.attachedDocument, "AttachedDocument");
  return {
    parentDocumentId,
    xml: serialize(b, root, [
      // AE01/FAC01: la única extensión es la firma, que se añade al firmar.
      b.el("ext:UBLExtensions", null),
      b.t("cbc:UBLVersionID", UBL_VERSION),
      b.t("cbc:CustomizationID", ATTACHED_DOCUMENT.customizationId),
      b.t("cbc:ProfileID", ATTACHED_DOCUMENT.profileId),
      b.t("cbc:ProfileExecutionID", input.ambient),
      b.t("cbc:ID", input.id),
      b.t("cbc:IssueDate", input.issueDate),
      b.t("cbc:IssueTime", input.issueTime),
      b.t("cbc:DocumentType", ATTACHED_DOCUMENT.documentType),
      b.t("cbc:ParentDocumentID", parentDocumentId),
      b.el("cac:SenderParty", null, partyTaxScheme(b, supplier, "emisor")),
      b.el("cac:ReceiverParty", null, partyTaxScheme(b, customer, "adquiriente")),
      externalReference(b, input.documentXml),
      b.el(
        "cac:ParentDocumentLineReference",
        null,
        b.t("cbc:LineID", "1"),
        b.el(
          "cac:DocumentReference",
          null,
          b.t("cbc:ID", parentDocumentId),
          b.t("cbc:UUID", uuid, { schemeName: isInvoice ? CUFE_SCHEME_NAME : CUDE_SCHEME_NAME }),
          b.t("cbc:IssueDate", responseDate),
          b.t("cbc:DocumentType", ATTACHED_DOCUMENT.responseDocumentType),
          externalReference(b, input.applicationResponseXml),
          b.el(
            "cac:ResultOfVerification",
            null,
            b.t("cbc:ValidatorID", ATTACHED_DOCUMENT.validatorId),
            b.t("cbc:ValidationResultCode", resultCode),
            b.t("cbc:ValidationDate", responseDate),
            b.t("cbc:ValidationTime", responseTime),
          ),
        ),
      ),
    ]),
  };
}
