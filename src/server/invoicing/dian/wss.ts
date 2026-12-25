import "server-only";

import { randomUUID } from "node:crypto";

import { SignedXml } from "xml-crypto";

import type { SigningCredentials } from "../ubl/xades";

import {
  BASE64_ENCODING,
  SOAP12_NS,
  WCF_NS,
  WSA_NS,
  WSSE_NS,
  WSU_NS,
  X509_TOKEN_TYPE,
} from "./endpoints";

/**
 * Mensaje SOAP 1.2 firmado con WS-Security para los servicios de la DIAN, según
 * su WSDL (`binding-policy.wsdl`: Timestamp, token X.509 que endosa y firma de
 * `wsa:To`) y el anexo (suplemento F, ilustración 5: BinarySecurityToken,
 * RSA-SHA256, C14N exclusiva, SHA-256; ilustración 8: WS-Addressing con `To`).
 * Orden estricto del encabezado (`sp:Strict`): Timestamp, token y firma.
 */

const EXC_C14N = "http://www.w3.org/2001/10/xml-exc-c14n#";
const RSA_SHA256 = "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256";
const SHA256 = "http://www.w3.org/2001/04/xmlenc#sha256";

/** Vigencia del Timestamp (la DIAN responde con 5 minutos). */
const TIMESTAMP_TTL_MS = 5 * 60 * 1000;

export const escapeXml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** `2026-12-18T15:00:00.000Z`: UTC con milisegundos, como las respuestas del anexo. */
const utc = (at: Date) => at.toISOString();

export type SoapRequest = { action: string; to: string; body: string };

export function buildSignedSoapEnvelope(request: SoapRequest, credentials: SigningCredentials, now: Date): string {
  const signer = credentials.chain[0];
  if (!signer) throw new Error("El certificado de firma no trae el firmante.");
  const suffix = randomUUID();
  const tokenId = `X509-${suffix}`;
  const envelope =
    `<soap:Envelope xmlns:soap="${SOAP12_NS}" xmlns:wcf="${WCF_NS}">` +
    `<soap:Header xmlns:wsa="${WSA_NS}">` +
    `<wsse:Security xmlns:wsse="${WSSE_NS}" xmlns:wsu="${WSU_NS}">` +
    `<wsu:Timestamp wsu:Id="TS-${suffix}"><wsu:Created>${utc(now)}</wsu:Created>` +
    `<wsu:Expires>${utc(new Date(now.getTime() + TIMESTAMP_TTL_MS))}</wsu:Expires></wsu:Timestamp>` +
    `<wsse:BinarySecurityToken EncodingType="${BASE64_ENCODING}" ValueType="${X509_TOKEN_TYPE}" wsu:Id="${tokenId}">${signer.base64}</wsse:BinarySecurityToken>` +
    `</wsse:Security>` +
    `<wsa:Action>${escapeXml(request.action)}</wsa:Action>` +
    `<wsa:To xmlns:wsu="${WSU_NS}" wsu:Id="id-${suffix}">${escapeXml(request.to)}</wsa:To>` +
    `</soap:Header>` +
    `<soap:Body>${request.body}</soap:Body>` +
    `</soap:Envelope>`;

  const signature = credentials.usePrivateKey(
    (privateKey) =>
      new SignedXml({
        privateKey,
        idMode: "wssecurity",
        signatureAlgorithm: RSA_SHA256,
        canonicalizationAlgorithm: EXC_C14N,
        // La llave se identifica con una referencia directa al BinarySecurityToken.
        getKeyInfoContent: () =>
          `<wsse:SecurityTokenReference xmlns:wsse="${WSSE_NS}"><wsse:Reference URI="#${tokenId}" ValueType="${X509_TOKEN_TYPE}"/></wsse:SecurityTokenReference>`,
      }),
  );
  signature.addReference({
    xpath: `//*[local-name(.)='To' and namespace-uri(.)='${WSA_NS}']`,
    transforms: [EXC_C14N],
    digestAlgorithm: SHA256,
  });
  signature.computeSignature(envelope, {
    prefix: "ds",
    attrs: { Id: `SIG-${suffix}` },
    location: { reference: `//*[local-name(.)='Security' and namespace-uri(.)='${WSSE_NS}']`, action: "append" },
  });
  return signature.getSignedXml();
}
