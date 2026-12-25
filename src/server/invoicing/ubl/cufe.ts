import { createHash } from "node:crypto";

import type { DianAmbientCode } from "../dian-env";

import { SEARCH_QR_URL } from "./codes";

/**
 * CUFE, código de seguridad del software y contenido del QR, según el Anexo
 * Técnico 1.9 (numerales 11.2, 11.3 y 11.7). Funciones puras.
 */

/** Pesos enteros con dos decimales, sin separador de miles (`1785000.00`). */
export function formatAmount(pesos: number): string {
  if (!Number.isSafeInteger(pesos) || pesos < 0) throw new Error("Monto inválido: se espera un entero de pesos >= 0.");
  return `${pesos}.00`;
}

const sha384 = (text: string) => createHash("sha384").update(text, "utf8").digest("hex");

export type CufeInput = {
  /** `cbc:ID`: prefijo + número, sin espacios. */
  number: string;
  /** `cbc:IssueDate` (`AAAA-MM-DD`). */
  issueDate: string;
  /** `cbc:IssueTime` con zona (`10:53:10-05:00`). */
  issueTime: string;
  /** `LineExtensionAmount` (valor sin impuestos), en pesos. */
  lineExtension: number;
  /** Impuesto 01 (IVA), 04 (INC) y 03 (ICA), en pesos; 0 si no está. */
  vat: number;
  inc: number;
  ica: number;
  /** `PayableAmount`, en pesos. */
  payable: number;
  /** NIT del emisor sin DV. */
  issuerNit: string;
  /** Documento del adquiriente sin DV. */
  customerId: string;
  /** Clave técnica del rango de numeración. */
  technicalKey: string;
  /** Tipo de ambiente: 1 producción, 2 pruebas. */
  ambient: DianAmbientCode;
};

/** Cadena del CUFE (11.2): NumFac + FecFac + HorFac + ValFac + 01 + ValImp1 + 04 + ValImp2 + 03 + ValImp3 + ValTot + NitOFE + NumAdq + ClTec + TipoAmbiente. */
export function cufeSource(input: CufeInput): string {
  return [
    input.number,
    input.issueDate,
    input.issueTime,
    formatAmount(input.lineExtension),
    "01",
    formatAmount(input.vat),
    "04",
    formatAmount(input.inc),
    "03",
    formatAmount(input.ica),
    formatAmount(input.payable),
    input.issuerNit,
    input.customerId,
    input.technicalKey,
    input.ambient,
  ].join("");
}

/** CUFE: SHA-384 de `cufeSource`, en hexadecimal (96 caracteres). */
export function computeCufe(input: CufeInput): string {
  return sha384(cufeSource(input));
}

export type CudeInput = Omit<CufeInput, "technicalKey"> & {
  /** PIN del software (el CUDE no usa la clave técnica). */
  softwarePin: string;
};

/**
 * Cadena del CUDE de la nota crédito (11.4.3): NumNC + FecNC + HorNC + ValNC + 01 +
 * ValImp1 + 04 + ValImp2 + 03 + ValImp3 + ValTot + NitOFE + NumAdq + Software-PIN + TipoAmbiente.
 */
export function cudeSource(input: CudeInput): string {
  const { softwarePin, ...rest } = input;
  return cufeSource({ ...rest, technicalKey: softwarePin });
}

/** CUDE: SHA-384 de `cudeSource`, en hexadecimal (96 caracteres). */
export function computeCude(input: CudeInput): string {
  return sha384(cudeSource(input));
}

/** SoftwareSecurityCode (11.3): SHA-384(Id del software + PIN + número del documento). */
export function softwareSecurityCode(softwareId: string, softwarePin: string, documentNumber: string): string {
  return sha384(`${softwareId}${softwarePin}${documentNumber}`);
}

/** URL de consulta del documento en la DIAN (11.7.1), por ambiente. Va en `sts:QRCode`. */
export function documentSearchUrl(ambient: DianAmbientCode, cufe: string): string {
  return `${SEARCH_QR_URL[ambient]}${cufe}`;
}

export type QrInput = {
  number: string;
  issueDate: string;
  issueTime: string;
  issuerNit: string;
  customerId: string;
  lineExtension: number;
  vat: number;
  /** Suma de los impuestos distintos del IVA. */
  otherTaxes: number;
  payable: number;
  cufe: string;
  ambient: DianAmbientCode;
};

/**
 * Texto del código QR de la representación gráfica (11.7): una línea por campo,
 * en el orden del anexo, y al final la URL de consulta, como en su ejemplo.
 */
export function qrContent(input: QrInput): string {
  return [
    `NumFac: ${input.number}`,
    `FecFac: ${input.issueDate}`,
    `HorFac: ${input.issueTime}`,
    `NitFac: ${input.issuerNit}`,
    `DocAdq: ${input.customerId}`,
    `ValFac: ${formatAmount(input.lineExtension)}`,
    `ValIva: ${formatAmount(input.vat)}`,
    `ValOtroIm: ${formatAmount(input.otherTaxes)}`,
    `ValTolFac: ${formatAmount(input.payable)}`,
    `CUFE: ${input.cufe}`,
    documentSearchUrl(input.ambient, input.cufe),
  ].join("\n");
}
