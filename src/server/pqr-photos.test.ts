import { describe, expect, it } from "vitest";

import { GPS_SENTINEL, jpegOfSize, jpegWithGps, jpegWithSize, SAMPLE_JPEG } from "@/test/jpeg";

import { UserError } from "./errors";
import { cleanJpeg, cleanPhotos } from "./pqr-photos";

/** Marcadores de segmento del JPEG, en orden, hasta el inicio de los datos comprimidos. */
function markers(jpeg: Buffer): number[] {
  const found: number[] = [];
  let offset = 2;
  while (offset < jpeg.length) {
    const marker = jpeg[offset + 1] ?? 0;
    found.push(marker);
    if (marker === 0xda) break;
    offset += 2 + jpeg.readUInt16BE(offset + 2);
  }
  return found;
}

describe("fotos de las PQR", () => {
  it("acepta un JPEG real y devuelve sus dimensiones", () => {
    const photo = cleanJpeg(SAMPLE_JPEG);
    expect(photo).toMatchObject({ width: 24, height: 16 });
    expect(photo.jpeg.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(photo.jpeg.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]));
  });

  it("quita la ubicación GPS y todo el EXIF; deja solo JFIF, tablas y la imagen", () => {
    const withGps = jpegWithGps();
    expect(withGps.includes(GPS_SENTINEL)).toBe(true);
    const { jpeg } = cleanJpeg(withGps);
    expect(jpeg.includes(GPS_SENTINEL)).toBe(false);
    expect(jpeg.includes("Exif")).toBe(false);
    expect(jpeg.includes("Photoshop")).toBe(false);
    expect(markers(jpeg).filter((m) => m >= 0xe1 && m <= 0xef)).toEqual([]);
    expect(markers(jpeg)[0]).toBe(0xe0);
    // La misma imagen que el original sin metadatos: limpiar dos veces no cambia nada.
    expect(cleanJpeg(SAMPLE_JPEG).jpeg).toEqual(jpeg);
    expect(cleanJpeg(jpeg).jpeg).toEqual(jpeg);
  });

  it("descarta lo que venga después del fin de la imagen", () => {
    const trailing = Buffer.concat([SAMPLE_JPEG, Buffer.from(GPS_SENTINEL)]);
    expect(cleanJpeg(trailing).jpeg.includes(GPS_SENTINEL)).toBe(false);
  });

  it.each([
    ["vacío", Buffer.alloc(0)],
    ["texto con extensión .jpg", Buffer.from("esto no es una foto")],
    ["un PNG", Buffer.from("89504e470d0a1a0a0000000d49484452", "hex")],
    ["solo el encabezado de JPEG", Buffer.from([0xff, 0xd8, 0xff, 0xe0])],
    ["cortado antes del final", SAMPLE_JPEG.subarray(0, SAMPLE_JPEG.length - 40)],
    ["sin fin de imagen", SAMPLE_JPEG.subarray(0, SAMPLE_JPEG.length - 2)],
  ])("rechaza un archivo falso: %s", (_, bytes) => {
    expect(() => cleanJpeg(bytes)).toThrow(UserError);
    expect(() => cleanJpeg(bytes)).toThrow("Cada foto debe ser una imagen JPEG válida.");
  });

  it("rechaza una foto de más de 300 KB", () => {
    expect(() => cleanJpeg(jpegOfSize(300 * 1024 + 1))).toThrow("Cada foto puede pesar máximo 300 KB.");
    expect(() => cleanJpeg(jpegOfSize(300 * 1024 - 2000))).not.toThrow();
  });

  it("rechaza una foto de más de 1.600 píxeles por lado", () => {
    expect(cleanJpeg(jpegWithSize(1600, 1200))).toMatchObject({ width: 1600, height: 1200 });
    expect(() => cleanJpeg(jpegWithSize(1601, 900))).toThrow("máximo 1.600 píxeles");
    expect(() => cleanJpeg(jpegWithSize(900, 1601))).toThrow("máximo 1.600 píxeles");
    expect(() => cleanJpeg(jpegWithSize(0, 10))).toThrow(UserError);
  });

  it("acepta hasta 3 fotos; la cuarta no", () => {
    expect(cleanPhotos([SAMPLE_JPEG, SAMPLE_JPEG, SAMPLE_JPEG])).toHaveLength(3);
    expect(() => cleanPhotos([SAMPLE_JPEG, SAMPLE_JPEG, SAMPLE_JPEG, SAMPLE_JPEG])).toThrow("máximo 3 fotos");
  });
});
