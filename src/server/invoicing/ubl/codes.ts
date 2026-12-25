/**
 * Literales y códigos del Anexo Técnico de Factura Electrónica de Venta 1.9 de
 * la DIAN (Resolución 000165 de 2023) que usa el XML. Cada uno cita su tabla o
 * regla del anexo: no se añaden códigos que no estén en él.
 */

/** Agencia DIAN en los atributos `schemeAgencyID` / `schemeAgencyName` (FAB, FAJ22-23, FAK22-23). */
export const DIAN_AGENCY = {
  schemeAgencyID: "195",
  schemeAgencyName: "CO, DIAN (Dirección de Impuestos y Aduanas Nacionales)",
} as const;

/** NIT de la DIAN (AuthorizationProviderID, FAB33): 800197268, DV 4. */
export const DIAN_NIT = { number: "800197268", dv: "4" } as const;

/** País de origen de la factura (InvoiceSource, FAB22-26). */
export const INVOICE_SOURCE = {
  listAgencyID: "6",
  listAgencyName: "United Nations Economic Commission for Europe",
  listSchemeURI: "urn:oasis:names:specification:ubl:codelist:gc:CountryIdentificationCode-2.1",
  code: "CO",
} as const;

/** FAD01. */
export const UBL_VERSION = "UBL 2.1";
/** FAD02, tabla 13.1.5.1: 10 = Estándar. */
export const CUSTOMIZATION_STANDARD = "10";
/** FAD03. */
export const PROFILE_ID = "DIAN 2.1: Factura Electrónica de Venta";
/** FAD08, lista AlgoritmoCUFE. */
export const CUFE_SCHEME_NAME = "CUFE-SHA384";
/** FAD12, tabla 13.1.3: 01 = Factura electrónica de venta. */
export const INVOICE_TYPE_SALE = "01";
/** FAD15, ISO 4217. */
export const CURRENCY = "COP";

/** Tabla 13.2.3 (AdditionalAccountID): 1 persona jurídica, 2 persona natural. */
export const PERSON_TYPE = { legal: "1", natural: "2" } as const;

/** Tabla 13.2.1 (Tipo de identificador fiscal): 13 cédula de ciudadanía, 31 NIT. */
export const ID_TYPE = { citizenshipCard: "13", nit: "31" } as const;

/** Tabla 13.2.6.2 (tributos del grupo PartyTaxScheme). */
export const PARTY_TAX_SCHEME = {
  vat: { id: "01", name: "IVA" },
  notApplicable: { id: "ZZ", name: "No aplica" },
} as const;

/** Tabla 13.2.6.1: responsabilidad del adquiriente persona natural no responsable (FAK26). */
export const CUSTOMER_TAX_LEVEL = "R-99-PN";

/** Tabla 13.2.2 (tributos): IVA. */
export const VAT_TAX = { id: "01", name: "IVA" } as const;

/** Tabla 13.3.4.1 (formas de pago, FAN02): 1 = contado. */
export const PAYMENT_FORM = { cash: "1" } as const;

/** Tabla 13.3.4.2 (medios de pago, FAN03): 47 = transferencia débito bancaria (PSE). */
export const PAYMENT_MEANS = { bankDebitTransfer: "47" } as const;

/** Tabla 13.3.6 (unidades de cantidad): 94 = unidad. */
export const UNIT_CODE = "94";

/**
 * Tabla 13.3.5: 999 = estándar de adopción del contribuyente (FAZ09 exige la
 * identificación estándar del ítem; con 999 no se valida el `schemeName` y no se
 * usa `schemeAgencyID`).
 */
export const OWN_ITEM_STANDARD = { schemeID: "999", schemeName: "Estándar de adopción del contribuyente" } as const;

/** Códigos propios (estándar 999) de cada concepto facturado. */
export const ITEM_CODES = {
  ordinary_fee: "KP-CUOTA-ORD",
  extraordinary_fee: "KP-CUOTA-EXT",
  fine: "KP-MULTA",
  late_interest: "KP-INT-MORA",
  advance_payment: "KP-ANTICIPO",
} as const;

/** URL de consulta del documento (11.7.1), por ambiente. `documentkey` = CUFE. */
export const SEARCH_QR_URL = {
  "1": "https://catalogo-vpfe.dian.gov.co/document/searchqr?documentkey=",
  "2": "https://catalogo-vpfe-hab.dian.gov.co/document/searchqr?documentkey=",
} as const;

/** Espacios de nombres del XML (UBL 2.1 y extensiones DIAN). */
export const NS = {
  invoice: "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2",
  cac: "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
  cbc: "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2",
  ext: "urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2",
  sts: "dian:gov:co:facturaelectronica:Structures-2-1",
  ds: "http://www.w3.org/2000/09/xmldsig#",
  xades: "http://uri.etsi.org/01903/v1.3.2#",
  xades141: "http://uri.etsi.org/01903/v1.4.1#",
  xsi: "http://www.w3.org/2001/XMLSchema-instance",
} as const;
