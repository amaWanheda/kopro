import type { DianEnvironment } from "../dian-env";

/**
 * Servicio web de la DIAN por ambiente: `soap12:address` de los WSDL oficiales
 * (copia en `./wsdl`). El anexo no trae las URL: remite al catálogo.
 */
export const DIAN_SERVICE_URL: Record<DianEnvironment, string> = {
  habilitacion: "https://vpfe-hab.dian.gov.co/WcfDianCustomerServices.svc",
  produccion: "https://vpfe.dian.gov.co/WcfDianCustomerServices.svc",
};

/** Espacio de nombres de las operaciones (`tns` del WSDL). */
export const WCF_NS = "http://wcf.dian.colombia";

/** `wsaw:Action` de cada operación (WSDL, portType `IWcfDianCustomerServices`). */
export const SOAP_ACTION = {
  SendTestSetAsync: "http://wcf.dian.colombia/IWcfDianCustomerServices/SendTestSetAsync",
  SendBillSync: "http://wcf.dian.colombia/IWcfDianCustomerServices/SendBillSync",
  GetStatusZip: "http://wcf.dian.colombia/IWcfDianCustomerServices/GetStatusZip",
  GetStatus: "http://wcf.dian.colombia/IWcfDianCustomerServices/GetStatus",
} as const;

export type DianOperation = keyof typeof SOAP_ACTION;

/** Espacios de nombres de las respuestas (xsd3, xsd5, xsd6 y arreglos de .NET). */
export const RESPONSE_NS = {
  dianResponse: "http://schemas.datacontract.org/2004/07/DianResponse",
  upload: "http://schemas.datacontract.org/2004/07/UploadDocumentResponse",
  trackId: "http://schemas.datacontract.org/2004/07/XmlParamsResponseTrackId",
  arrays: "http://schemas.microsoft.com/2003/10/Serialization/Arrays",
} as const;

export const SOAP12_NS = "http://www.w3.org/2003/05/soap-envelope";
export const WSA_NS = "http://www.w3.org/2005/08/addressing";
export const WSSE_NS = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd";
export const WSU_NS = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd";
export const X509_TOKEN_TYPE = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-x509-token-profile-1.0#X509v3";
export const BASE64_ENCODING = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary";
