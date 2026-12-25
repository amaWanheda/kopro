import "server-only";

import { UserError } from "../errors";

export type InvoicingErrorCode =
  | "range_missing"
  | "range_exhausted"
  | "range_expired"
  | "issuer_incomplete"
  | "vat_rate_missing"
  | "lot_without_resident"
  | "nothing_to_invoice"
  | "inconsistent_data"
  | "customer_incomplete"
  /** El residente no tiene la cédula cifrada guardada (`residents.document_encrypted`). */
  | "customer_document_missing"
  /** Falta o no es válida la llave PII_ENCRYPTION_KEY, o la cédula guardada no se pudo abrir. */
  | "customer_document_unreadable"
  | "dian_config_incomplete"
  /** El certificado de firma no se pudo leer, no tiene llave o no está vigente. */
  | "certificate_invalid"
  /** La DIAN no respondió (red, tiempo de espera, servicio caído): se reintenta. */
  | "dian_unavailable"
  /** La DIAN respondió con un error que no se arregla reintentando (falla SOAP, respuesta inesperada). */
  | "dian_fault"
  /** La DIAN sigue sin registro del documento (código 66) tras los reenvíos permitidos. */
  | "dian_not_found"
  /** La DIAN rechazó la factura (reglas de validación). */
  | "dian_rejected";

/**
 * Fallo de facturación: el mensaje se muestra a la administración y se guarda
 * en las alertas de la administración, así que nunca lleva datos personales.
 */
export class InvoicingError extends UserError {
  constructor(
    public readonly code: InvoicingErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "InvoicingError";
  }
}

/**
 * Error del servicio web de la DIAN. `retryable`: la DIAN no respondió y nada
 * cambió; la tarea (Inngest, Fase 2c) lo vuelve a intentar. Un error no
 * reintentable no se repite: se alerta a la administración.
 */
export class DianServiceError extends InvoicingError {
  constructor(
    code: "dian_unavailable" | "dian_fault",
    message: string,
    public readonly retryable: boolean,
  ) {
    super(code, message);
    this.name = "DianServiceError";
  }
}
