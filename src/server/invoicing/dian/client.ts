import "server-only";

import { DOMParser, type Element } from "@xmldom/xmldom";

import type { DianEnvironment } from "../dian-env";
import { DianServiceError } from "../errors";
import type { SigningCredentials } from "../ubl/xades";

import { DIAN_SERVICE_URL, type DianOperation, RESPONSE_NS, SOAP12_NS, SOAP_ACTION, WCF_NS } from "./endpoints";
import { sanitizeDianText } from "./messages";
import { buildSignedSoapEnvelope, escapeXml } from "./wss";

/**
 * Cliente de los servicios web de la DIAN (anexo 7.9-7.12; elementos del WSDL
 * oficial, copia en `./wsdl`). Ni la petición ni la respuesta completas salen
 * en logs ni en errores: los errores solo dicen qué operación falló y por qué.
 */

/** Respuesta `DianResponse` (xsd3): envío síncrono y consultas. */
export type DianResult = {
  isValid: boolean | null;
  statusCode: string | null;
  statusDescription: string | null;
  statusMessage: string | null;
  /** Reglas incumplidas y notificaciones (`ErrorMessage/string`), ya sin datos personales. */
  errors: string[];
  /** ApplicationResponse de la DIAN (`XmlBase64Bytes` decodificado). */
  applicationResponse: string | null;
  documentKey: string | null;
  fileName: string | null;
};

/** Respuesta `UploadDocumentResponse` (xsd5) de `SendTestSetAsync`. */
export type UploadResult = { zipKey: string | null; errors: string[] };

export type DianClientOptions = {
  environment: DianEnvironment;
  credentials: SigningCredentials;
  /** Solo para pruebas: otra URL (https, o http en localhost). Por defecto, la del ambiente. */
  endpoint?: string;
  /** Tiempo máximo de cada llamada. */
  timeoutMs?: number;
  now?: () => Date;
};

const DEFAULT_TIMEOUT_MS = 60_000;
/** Respuestas HTTP que indican que la DIAN no pudo atender ahora: se reintenta. */
const RETRYABLE_HTTP = new Set([408, 429, 502, 503, 504]);

function resolveEndpoint(options: DianClientOptions): string {
  const url = new URL(options.endpoint ?? DIAN_SERVICE_URL[options.environment]);
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new Error("El servicio de la DIAN solo se llama por HTTPS.");
  }
  return url.toString();
}

const parser = () =>
  new DOMParser({
    onError: (level, message) => {
      if (level !== "warning") throw new Error(message);
    },
  });

/** Primer elemento descendiente con ese nombre local y espacio de nombres. */
function first(node: Element, ns: string, local: string): Element | null {
  return node.getElementsByTagNameNS(ns, local)[0] ?? null;
}

const isNil = (element: Element) =>
  element.getAttributeNS("http://www.w3.org/2001/XMLSchema-instance", "nil") === "true";

function text(node: Element, ns: string, local: string): string | null {
  const element = first(node, ns, local);
  if (!element || isNil(element)) return null;
  return element.textContent?.trim() || null;
}

function parseDianResponse(node: Element): DianResult {
  const ns = RESPONSE_NS.dianResponse;
  const errorList = first(node, ns, "ErrorMessage");
  const errors = errorList
    ? Array.from(errorList.getElementsByTagNameNS(RESPONSE_NS.arrays, "string"))
        .map((s) => sanitizeDianText(s.textContent ?? ""))
        .filter(Boolean)
    : [];
  const base64 = text(node, ns, "XmlBase64Bytes");
  const valid = text(node, ns, "IsValid");
  const description = text(node, ns, "StatusDescription");
  const message = text(node, ns, "StatusMessage");
  return {
    isValid: valid === null ? null : valid === "true",
    statusCode: text(node, ns, "StatusCode"),
    statusDescription: description && sanitizeDianText(description),
    statusMessage: message && sanitizeDianText(message),
    errors,
    applicationResponse: base64 ? Buffer.from(base64, "base64").toString("utf8") : null,
    documentKey: text(node, ns, "XmlDocumentKey"),
    fileName: text(node, ns, "XmlFileName"),
  };
}

export class DianClient {
  readonly #options: DianClientOptions;
  readonly #endpoint: string;

  constructor(options: DianClientOptions) {
    this.#options = options;
    this.#endpoint = resolveEndpoint(options);
  }

  /** Habilitación: envía el ZIP al set de pruebas y devuelve el `ZipKey` (anexo 7.9). */
  async sendTestSetAsync(fileName: string, zip: Buffer, testSetId: string): Promise<UploadResult> {
    const result = await this.#call(
      "SendTestSetAsync",
      `<wcf:SendTestSetAsync><wcf:fileName>${escapeXml(fileName)}</wcf:fileName>` +
        `<wcf:contentFile>${zip.toString("base64")}</wcf:contentFile>` +
        `<wcf:testSetId>${escapeXml(testSetId)}</wcf:testSetId></wcf:SendTestSetAsync>`,
    );
    const node = first(result, WCF_NS, "SendTestSetAsyncResult");
    if (!node) throw this.#unexpected("SendTestSetAsync");
    const errors = Array.from(node.getElementsByTagNameNS(RESPONSE_NS.trackId, "XmlParamsResponseTrackId"))
      .map((e) => sanitizeDianText(text(e, RESPONSE_NS.trackId, "ProcessedMessage") ?? ""))
      .filter(Boolean);
    return { zipKey: text(node, RESPONSE_NS.upload, "ZipKey"), errors };
  }

  /** Producción: envía el ZIP con una factura y devuelve la validación (anexo 7.10). */
  async sendBillSync(fileName: string, zip: Buffer): Promise<DianResult> {
    const result = await this.#call(
      "SendBillSync",
      `<wcf:SendBillSync><wcf:fileName>${escapeXml(fileName)}</wcf:fileName>` +
        `<wcf:contentFile>${zip.toString("base64")}</wcf:contentFile></wcf:SendBillSync>`,
    );
    const node = first(result, WCF_NS, "SendBillSyncResult");
    if (!node) throw this.#unexpected("SendBillSync");
    return parseDianResponse(node);
  }

  /** Estado de los documentos de un ZIP por su `ZipKey` (anexo 7.12). */
  async getStatusZip(trackId: string): Promise<DianResult[]> {
    const result = await this.#call(
      "GetStatusZip",
      `<wcf:GetStatusZip><wcf:trackId>${escapeXml(trackId)}</wcf:trackId></wcf:GetStatusZip>`,
    );
    const node = first(result, WCF_NS, "GetStatusZipResult");
    if (!node) throw this.#unexpected("GetStatusZip");
    return Array.from(node.getElementsByTagNameNS(RESPONSE_NS.dianResponse, "DianResponse")).map(parseDianResponse);
  }

  /** Estado de un documento por su CUFE o trackId (anexo 7.11). */
  async getStatus(trackId: string): Promise<DianResult> {
    const result = await this.#call(
      "GetStatus",
      `<wcf:GetStatus><wcf:trackId>${escapeXml(trackId)}</wcf:trackId></wcf:GetStatus>`,
    );
    const node = first(result, WCF_NS, "GetStatusResult");
    if (!node) throw this.#unexpected("GetStatus");
    return parseDianResponse(node);
  }

  #unexpected(operation: DianOperation): DianServiceError {
    return new DianServiceError("dian_fault", `La DIAN respondió ${operation} con un formato inesperado.`, false);
  }

  /** Envía la operación firmada y devuelve el `soap:Body` de la respuesta. */
  async #call(operation: DianOperation, body: string): Promise<Element> {
    const now = this.#options.now?.() ?? new Date();
    const envelope = buildSignedSoapEnvelope(
      { action: SOAP_ACTION[operation], to: this.#endpoint, body },
      this.#options.credentials,
      now,
    );

    let response: Response;
    let payload: string;
    try {
      response = await fetch(this.#endpoint, {
        method: "POST",
        headers: { "Content-Type": `application/soap+xml; charset=utf-8; action="${SOAP_ACTION[operation]}"` },
        body: envelope,
        signal: AbortSignal.timeout(this.#options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
      payload = await response.text();
    } catch (error) {
      const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      throw new DianServiceError(
        "dian_unavailable",
        timeout ? `La DIAN no respondió a tiempo (${operation}).` : `No se pudo conectar con la DIAN (${operation}).`,
        true,
      );
    }
    if (RETRYABLE_HTTP.has(response.status)) {
      throw new DianServiceError("dian_unavailable", `La DIAN no está disponible (${operation}, HTTP ${response.status}).`, true);
    }

    let root: Element | null;
    try {
      root = parser().parseFromString(payload, "text/xml").documentElement as Element | null;
    } catch {
      root = null;
    }
    const soapBody = root ? first(root, SOAP12_NS, "Body") : null;
    if (!soapBody) {
      throw new DianServiceError(
        response.ok ? "dian_fault" : "dian_unavailable",
        `La DIAN respondió ${operation} sin un mensaje SOAP (HTTP ${response.status}).`,
        // Un 5xx sin SOAP suele ser una caída del servicio: se reintenta.
        !response.ok && response.status >= 500,
      );
    }
    const fault = first(soapBody, SOAP12_NS, "Fault");
    if (fault) {
      const reason = sanitizeDianText(text(fault, SOAP12_NS, "Text") ?? "sin detalle").slice(0, 300);
      throw new DianServiceError("dian_fault", `La DIAN rechazó la llamada ${operation}: ${reason}`, false);
    }
    if (!response.ok) {
      throw new DianServiceError("dian_fault", `La DIAN respondió ${operation} con HTTP ${response.status}.`, false);
    }
    return soapBody;
  }
}
