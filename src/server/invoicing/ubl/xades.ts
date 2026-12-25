import "server-only";

import { createHash, randomUUID, X509Certificate } from "node:crypto";

import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import forge from "node-forge";
import { SignedXml } from "xml-crypto";

import { InvoicingError } from "../errors";

import { NS } from "./codes";

/**
 * Firma XAdES-EPES de la factura según el Anexo Técnico 1.9 (sección 10 y
 * política de firma v2 de la DIAN): XMLDSig enveloped dentro del segundo
 * `ext:UBLExtension`, RSA-SHA256, C14N 1.0 y tres referencias (documento,
 * KeyInfo y SignedProperties, DC02). Librerías: node-forge solo para abrir el
 * .p12 (Node no lee PKCS#12) y xml-crypto para la firma XMLDSig; las
 * propiedades XAdES se escriben aquí, campo por campo del anexo.
 */

export const XMLDSIG = {
  c14n: "http://www.w3.org/TR/2001/REC-xml-c14n-20010315",
  rsaSha256: "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256",
  sha256: "http://www.w3.org/2001/04/xmlenc#sha256",
  enveloped: "http://www.w3.org/2000/09/xmldsig#enveloped-signature",
} as const;

/** Política de firma de la DIAN (anexo 10.8) y el SHA-256 de su PDF, en base64. */
export const DIAN_SIGNATURE_POLICY = {
  identifier: "https://facturaelectronica.dian.gov.co/politicadefirma/v2/politicadefirmav2.pdf",
  sha256: "dMoMvtcG5aIzgYo0tIsSQeVJBDnUnfSOfBpxXrmor0Y=",
} as const;

/** Rol del firmante: el emisor de la factura (anexo 10.9). */
const SIGNER_ROLE = "supplier";
const SIGNED_PROPERTIES_TYPE = "http://uri.etsi.org/01903#SignedProperties";

type ChainCert = {
  /** Certificado en DER, base64. */
  base64: string;
  /** SHA-256 del DER, base64 (`xades:CertDigest`). */
  digest: string;
  issuerName: string;
  /** Número de serie en decimal (`ds:X509SerialNumber` es un entero). */
  serialNumber: string;
  notBefore: Date;
  notAfter: Date;
};

/**
 * Llave y cadena del certificado de firma, solo en memoria. La llave privada no
 * se puede leer desde fuera ni sale al serializar o inspeccionar el objeto.
 */
export class SigningCredentials {
  readonly #privateKeyPem: string;
  /** Firmante primero, luego sus emisores hasta la raíz que venga en el .p12. */
  readonly chain: readonly ChainCert[];

  constructor(privateKeyPem: string, chain: readonly ChainCert[]) {
    this.#privateKeyPem = privateKeyPem;
    this.chain = chain;
  }

  /** @internal Solo para `signInvoiceXml`. */
  usePrivateKey<T>(fn: (pem: string) => T): T {
    return fn(this.#privateKeyPem);
  }

  toJSON() {
    return { privateKey: "[oculta]", chain: this.chain.map((c) => c.issuerName) };
  }

  toString() {
    return "SigningCredentials([oculta])";
  }

  [Symbol.for("nodejs.util.inspect.custom")]() {
    return this.toString();
  }
}

function invalidCertificate(reason: string): InvoicingError {
  // Nunca el contenido del certificado ni la contraseña: solo qué variable revisar.
  return new InvoicingError("certificate_invalid", `Certificado de firma inválido (DIAN_CERT_P12_BASE64 / DIAN_CERT_PASSWORD): ${reason}`);
}

function chainCert(cert: forge.pki.Certificate): ChainCert {
  const der = Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes(), "binary");
  const x509 = new X509Certificate(der);
  return {
    base64: der.toString("base64"),
    digest: createHash("sha256").update(der).digest("base64"),
    // Atributos en el orden del certificado, separados por comas, como el ejemplo del anexo.
    issuerName: x509.issuer.split("\n").join(","),
    serialNumber: BigInt(`0x${x509.serialNumber}`).toString(10),
    notBefore: new Date(x509.validFrom),
    notAfter: new Date(x509.validTo),
  };
}

/** Abre el .p12 (base64 + contraseña) en memoria y ordena la cadena desde el firmante. */
export function loadSigningCredentials(p12Base64: string, password: string): SigningCredentials {
  let p12: forge.pkcs12.Pkcs12Pfx;
  try {
    const der = Buffer.from(p12Base64, "base64").toString("binary");
    p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(der), password);
  } catch {
    throw invalidCertificate("no se pudo abrir el archivo .p12 con esa contraseña.");
  }

  const keyBags = [
    ...(p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag ?? ""] ?? []),
    ...(p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag ?? ""] ?? []),
  ];
  const key = keyBags.find((b) => b.key)?.key;
  if (!key || keyBags.length !== 1) throw invalidCertificate("debe traer exactamente una llave privada RSA.");

  const certs = (p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag ?? ""] ?? []).flatMap((b) =>
    b.cert ? [b.cert] : [],
  );
  const signer = certs.find((c) => {
    const publicKey = c.publicKey as forge.pki.rsa.PublicKey;
    return publicKey.n?.equals(key.n) && publicKey.e?.equals(key.e);
  });
  if (!signer) throw invalidCertificate("ningún certificado corresponde a la llave privada.");

  const chain = [signer];
  for (let current = signer; !current.isIssuer(current); ) {
    const issuer = certs.find((c) => c !== current && current.isIssuer(c) && !chain.includes(c));
    if (!issuer) break;
    chain.push(issuer);
    current = issuer;
  }
  return new SigningCredentials(forge.pki.privateKeyToPem(key), chain.map(chainCert));
}

const escapeXml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** `2019-06-21T19:09:35.993-05:00`: hora de Colombia con milisegundos, como el ejemplo del anexo. */
export function xadesSigningTime(at: Date): string {
  return new Date(at.getTime() - 5 * 60 * 60 * 1000).toISOString().replace("Z", "-05:00");
}

function qualifyingProperties(signatureId: string, credentials: SigningCredentials, signingTime: Date): string {
  const digest = (value: string) =>
    `<ds:DigestMethod Algorithm="${XMLDSIG.sha256}"/><ds:DigestValue>${value}</ds:DigestValue>`;
  const certs = credentials.chain
    .map(
      (c) =>
        `<xades:Cert><xades:CertDigest>${digest(c.digest)}</xades:CertDigest>` +
        `<xades:IssuerSerial><ds:X509IssuerName>${escapeXml(c.issuerName)}</ds:X509IssuerName>` +
        `<ds:X509SerialNumber>${c.serialNumber}</ds:X509SerialNumber></xades:IssuerSerial></xades:Cert>`,
    )
    .join("");
  return (
    `<xades:QualifyingProperties xmlns:xades="${NS.xades}" Target="#${signatureId}">` +
    `<xades:SignedProperties Id="${signatureId}-signedprops"><xades:SignedSignatureProperties>` +
    `<xades:SigningTime>${xadesSigningTime(signingTime)}</xades:SigningTime>` +
    `<xades:SigningCertificate>${certs}</xades:SigningCertificate>` +
    `<xades:SignaturePolicyIdentifier><xades:SignaturePolicyId>` +
    `<xades:SigPolicyId><xades:Identifier>${DIAN_SIGNATURE_POLICY.identifier}</xades:Identifier></xades:SigPolicyId>` +
    `<xades:SigPolicyHash>${digest(DIAN_SIGNATURE_POLICY.sha256)}</xades:SigPolicyHash>` +
    `</xades:SignaturePolicyId></xades:SignaturePolicyIdentifier>` +
    `<xades:SignerRole><xades:ClaimedRoles><xades:ClaimedRole>${SIGNER_ROLE}</xades:ClaimedRole></xades:ClaimedRoles></xades:SignerRole>` +
    `</xades:SignedSignatureProperties></xades:SignedProperties></xades:QualifyingProperties>`
  );
}

/**
 * Añade un `ext:UBLExtension` vacío después de los `existing` que ya trae el
 * documento: ahí va la firma (DC01: una sola firma). Solo cuenta las extensiones
 * hijas directas de `ext:UBLExtensions` (el contenido en CDATA de un
 * AttachedDocument no son nodos).
 */
function withSignatureExtension(xml: string, existing: number): string {
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const root = doc.documentElement;
  const extensions = root
    ? Array.from(root.childNodes).find((n) => n.namespaceURI === NS.ext && n.localName === "UBLExtensions")
    : undefined;
  const children = extensions
    ? Array.from(extensions.childNodes).filter((n) => n.namespaceURI === NS.ext && n.localName === "UBLExtension")
    : [];
  if (!extensions || children.length !== existing) {
    throw new InvoicingError("inconsistent_data", "El XML no trae las extensiones esperadas antes de firmarse.");
  }
  const extension = doc.createElementNS(NS.ext, "ext:UBLExtension");
  extension.appendChild(doc.createElementNS(NS.ext, "ext:ExtensionContent"));
  extensions.appendChild(extension);
  return new XMLSerializer().serializeToString(doc);
}

/**
 * Firma el XML de la factura. `signingTime` debe ser el mismo instante de la
 * emisión (FAD09e) y estar dentro de la vigencia del certificado.
 */
export function signInvoiceXml(xml: string, credentials: SigningCredentials, signingTime: Date): string {
  // Factura y nota crédito: la primera extensión es la de la DIAN; la firma va en la segunda.
  return signUblXml(xml, credentials, signingTime, 1);
}

/**
 * Firma XAdES-EPES de un documento UBL (misma política, algoritmos y
 * referencias que la factura) en un `ext:UBLExtension` nuevo, después de los
 * `existingExtensions` que ya trae. El AttachedDocument no trae ninguno: su
 * única extensión es la firma (anexo 6.4).
 */
export function signUblXml(xml: string, credentials: SigningCredentials, signingTime: Date, existingExtensions: number): string {
  const signer = credentials.chain[0];
  if (!signer) throw invalidCertificate("no trae el certificado del firmante.");
  if (signingTime < signer.notBefore || signingTime > signer.notAfter) {
    throw invalidCertificate("no está vigente en la fecha de la firma.");
  }

  const signatureId = `xmldsig-${randomUUID()}`;
  const keyInfoId = `${signatureId}-keyinfo`;
  const signature = credentials.usePrivateKey(
    (privateKey) =>
      new SignedXml({
        privateKey,
        signatureAlgorithm: XMLDSIG.rsaSha256,
        canonicalizationAlgorithm: XMLDSIG.c14n,
        keyInfoAttributes: { Id: keyInfoId },
        getKeyInfoContent: () =>
          `<ds:X509Data>${credentials.chain.map((c) => `<ds:X509Certificate>${c.base64}</ds:X509Certificate>`).join("")}</ds:X509Data>`,
        objects: [{ content: qualifyingProperties(signatureId, credentials, signingTime) }],
      }),
  );
  signature.addReference({
    xpath: "/*",
    isEmptyUri: true,
    id: `${signatureId}-ref0`,
    transforms: [XMLDSIG.enveloped],
    digestAlgorithm: XMLDSIG.sha256,
  });
  // KeyInfo y SignedProperties están dentro de la firma: se buscan por su Id después de insertarla.
  signature.addReference({ xpath: `//*[@Id='${keyInfoId}']`, transforms: [XMLDSIG.c14n], digestAlgorithm: XMLDSIG.sha256 });
  signature.addReference({
    xpath: `//*[@Id='${signatureId}-signedprops']`,
    type: SIGNED_PROPERTIES_TYPE,
    transforms: [XMLDSIG.c14n],
    digestAlgorithm: XMLDSIG.sha256,
  });
  signature.computeSignature(withSignatureExtension(xml, existingExtensions), {
    prefix: "ds",
    attrs: { Id: signatureId },
    location: {
      reference: `(/*/*[local-name()='UBLExtensions']/*[local-name()='UBLExtension'])[${existingExtensions + 1}]/*[local-name()='ExtensionContent']`,
      action: "append",
    },
  });
  return signature.getSignedXml();
}
