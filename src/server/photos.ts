import "server-only";

import { PHOTO_MAX_BYTES, PHOTO_MAX_SIDE } from "@/config/photos";

import { UserError } from "./errors";

/**
 * Fotos que se suben al panel o al portal (PQR, Mantenimiento). El navegador
 * ya las reduce y convierte a JPEG, pero el servidor no confía en eso: recorre los segmentos del archivo (sin librerías)
 * y solo acepta un JPEG real, base o progresivo, con un único fotograma de
 * máximo 1.600 píxeles por lado y 300 KB. Al recorrerlo arma una copia sin
 * metadatos: quita APP1 a APP15 (EXIF con la ubicación GPS, XMP, IPTC, perfiles)
 * y los comentarios, y deja solo JFIF (APP0) y Adobe (APP14, que dice cómo
 * leer los colores). Lo que venga después del fin de imagen se descarta.
 */

export type CleanPhoto = { jpeg: Buffer; width: number; height: number };

const INVALID = "Cada foto debe ser una imagen JPEG válida.";

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
/** Fotograma base, extendido y progresivo (Huffman): lo que producen los navegadores y las cámaras. */
const FRAME_MARKERS = new Set([0xc0, 0xc1, 0xc2]);
/** Tablas y reinicio: se copian tal cual. */
const TABLE_MARKERS = new Set([0xc4, 0xdb, 0xdd]);
const APP0 = 0xe0;
const APP14 = 0xee;
const COMMENT = 0xfe;

const isApp = (marker: number) => marker >= 0xe0 && marker <= 0xef;
/** Marcadores sin longitud dentro de los datos comprimidos (reinicio RST0–RST7). */
const isRestart = (marker: number) => marker >= 0xd0 && marker <= 0xd7;

function fail(message = INVALID): never {
  throw new UserError(message, "photos");
}

/** Valida una foto por su contenido y devuelve una copia sin metadatos, con sus dimensiones. */
export function cleanJpeg(bytes: Buffer): CleanPhoto {
  if (bytes.length === 0) fail();
  if (bytes.length > PHOTO_MAX_BYTES) fail("Cada foto puede pesar máximo 300 KB.");
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== SOI) fail();

  const kept: Buffer[] = [bytes.subarray(0, 2)];
  let offset = 2;
  let frame: { width: number; height: number } | null = null;
  let scans = 0;

  for (;;) {
    // Un marcador puede ir precedido de bytes de relleno 0xFF.
    if (offset >= bytes.length || bytes[offset] !== 0xff) fail();
    while (bytes[offset + 1] === 0xff) offset++;
    const marker = bytes[offset + 1];
    if (marker === undefined) fail();
    if (marker === EOI) {
      kept.push(bytes.subarray(offset, offset + 2));
      break;
    }
    if (marker === SOI || marker === 0x00 || isRestart(marker)) fail();
    if (offset + 4 > bytes.length) fail();
    const length = bytes.readUInt16BE(offset + 2);
    const end = offset + 2 + length;
    if (length < 2 || end > bytes.length) fail();
    const segment = bytes.subarray(offset, end);
    const data = bytes.subarray(offset + 4, end);

    if (FRAME_MARKERS.has(marker)) {
      // Precisión (1), alto (2), ancho (2), componentes (1) y 3 bytes por componente.
      if (frame || data.length < 6) fail();
      const components = data.readUInt8(5);
      if (data.readUInt8(0) !== 8 || (components !== 1 && components !== 3) || data.length !== 6 + 3 * components) fail();
      frame = { height: data.readUInt16BE(1), width: data.readUInt16BE(3) };
      kept.push(segment);
    } else if (TABLE_MARKERS.has(marker)) {
      kept.push(segment);
    } else if (marker === SOS) {
      if (!frame) fail();
      scans++;
      // Los datos comprimidos siguen hasta el próximo marcador que no sea 0xFF00 ni un reinicio.
      let cursor = end;
      while (cursor + 1 < bytes.length) {
        if (bytes[cursor] === 0xff) {
          const next = bytes[cursor + 1] ?? 0;
          if (next !== 0x00 && next !== 0xff && !isRestart(next)) break;
        }
        cursor++;
      }
      if (cursor + 1 >= bytes.length) fail();
      kept.push(bytes.subarray(offset, cursor));
      offset = cursor;
      continue;
    } else if (marker === APP0) {
      // Solo el encabezado JFIF; una miniatura (JFXX) se descarta como los demás metadatos.
      if (data.subarray(0, 5).toString("latin1") === "JFIF\0") kept.push(segment);
    } else if (marker === APP14) {
      if (data.subarray(0, 5).toString("latin1") === "Adobe") kept.push(segment);
    } else if (!isApp(marker) && marker !== COMMENT) {
      // Cualquier otro marcador (aritmético, sin pérdida, jerárquico, extensiones): no es una foto común.
      fail();
    }
    offset = end;
  }

  if (!frame || scans === 0) fail();
  const { width, height } = frame;
  if (width < 1 || height < 1) fail();
  if (width > PHOTO_MAX_SIDE || height > PHOTO_MAX_SIDE) {
    fail(`Cada foto puede medir máximo ${PHOTO_MAX_SIDE.toLocaleString("es-CO")} píxeles por lado.`);
  }
  return { jpeg: Buffer.concat(kept), width, height };
}

/** Valida la cantidad (máximo `max`) y cada foto; devuelve las copias limpias, en el mismo orden. */
export function cleanPhotoList(photos: readonly Buffer[], max: number): CleanPhoto[] {
  if (photos.length > max) fail(`Puedes adjuntar máximo ${max} fotos.`);
  return photos.map(cleanJpeg);
}
