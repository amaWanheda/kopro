import "server-only";

import { crc32 } from "node:zlib";

import PDFDocument from "pdfkit";

import { UserError } from "./errors";

/**
 * Imagen de la firma del paz y salvo: un PNG real, comprobado por su contenido
 * (firma, fragmentos con su CRC, IHDR al inicio e IEND al final), no por su
 * extensión ni por el tipo que declara el navegador.
 */

/** 200 KB. La base exige el mismo tope (`certificate_signers_png_size`). */
export const SIGNATURE_MAX_BYTES = 200 * 1024;
export const SIGNATURE_MAX_WIDTH = 2000;
export const SIGNATURE_MAX_HEIGHT = 1000;
export const SIGNATURE_MIN_SIDE = 20;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const INVALID = "La firma debe ser una imagen PNG válida.";

export type SignatureImage = { width: number; height: number };

/** Valida la imagen y devuelve sus dimensiones; si no sirve, `UserError` en el campo `signature`. */
export function validateSignaturePng(bytes: Buffer): SignatureImage {
  const fail = (message: string): never => {
    throw new UserError(message, "signature");
  };
  if (bytes.length === 0) fail("Adjunta la imagen de la firma.");
  if (bytes.length > SIGNATURE_MAX_BYTES) fail("La firma pesa más de 200 KB.");
  if (bytes.length < PNG_SIGNATURE.length + 12 + 13 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) fail(INVALID);

  let offset = 8;
  let image: SignatureImage | null = null;
  let ended = false;
  let hasData = false;
  while (offset < bytes.length) {
    if (ended || offset + 12 > bytes.length) fail(INVALID);
    const length = bytes.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > bytes.length) fail(INVALID);
    const type = bytes.subarray(offset + 4, offset + 8).toString("latin1");
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    if (crc32(bytes.subarray(offset + 4, offset + 8 + length)) !== bytes.readUInt32BE(offset + 8 + length)) fail(INVALID);
    if (offset === 8) {
      if (type !== "IHDR" || length !== 13) fail(INVALID);
      image = { width: data.readUInt32BE(0), height: data.readUInt32BE(4) };
    } else if (type === "IHDR") {
      fail(INVALID);
    }
    if (type === "IDAT") hasData = true;
    if (type === "IEND") ended = true;
    offset = end;
  }
  if (!image || !ended || !hasData) return fail(INVALID);

  const { width, height } = image;
  if (width < SIGNATURE_MIN_SIDE || height < SIGNATURE_MIN_SIDE || width > SIGNATURE_MAX_WIDTH || height > SIGNATURE_MAX_HEIGHT) {
    fail(`La firma debe medir entre ${SIGNATURE_MIN_SIDE} y ${SIGNATURE_MAX_WIDTH} píxeles de ancho y entre ${SIGNATURE_MIN_SIDE} y ${SIGNATURE_MAX_HEIGHT} de alto.`);
  }

  // Que el PDF la pueda usar (profundidad de color, entrelazado, paleta).
  try {
    new PDFDocument({ size: "LETTER" }).image(bytes, 0, 0, { width: 10 });
  } catch {
    fail(INVALID);
  }
  return image;
}
