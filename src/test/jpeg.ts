/**
 * JPEG reales para las pruebas de las fotos de las PQR. `SAMPLE_JPEG`: 24 × 16
 * píxeles, generado con `sips` (macOS), con JFIF, EXIF y un bloque de Photoshop.
 */
export const SAMPLE_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAGKADAAQAAAABAAAAEAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAEAAYAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAgICAgICAwICAwQDAwMEBQQEBAQFBwUFBQUFBwgHBwcHBwcICAgICAgICAoKCgoKCgsLCwsLDQ0NDQ0NDQ0NDf/bAEMBAgICAwMDBgMDBg0JBwkNDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDf/dAAQAAv/aAAwDAQACEQMRAD8A/NvRPhf9391+lewaJ8L/ALv7r9K+utE+F/3f3P6V7BonwvPy/uf0r6rPvFvf3z8z8JPHL4P3n4nyJonwvHy/uf0rqv8AhV4/54/pX3jonwvPy/uf0rqv+FXn/nj+lfkeM8W/3r98/wBDuGvHL/YIfvPxP//Z",
  "base64",
);

/** Texto que va dentro del EXIF de prueba: si aparece en lo guardado, la ubicación no se quitó. */
export const GPS_SENTINEL = "GPS-4.6097N-74.0817W";

const segment = (marker: number, payload: Buffer) => {
  const head = Buffer.alloc(4);
  head.writeUInt8(0xff, 0);
  head.writeUInt8(marker, 1);
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
};

/** APP1 EXIF con un GPS IFD real (latitud 4° 36' 35" N) y el texto `GPS_SENTINEL`. */
export function gpsExifSegment(): Buffer {
  const tiff = Buffer.alloc(80);
  tiff.write("MM", 0, "latin1");
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);
  // IFD0: una entrada, GPSInfo (0x8825) → GPS IFD en 26.
  tiff.writeUInt16BE(1, 8);
  tiff.writeUInt16BE(0x8825, 10);
  tiff.writeUInt16BE(4, 12);
  tiff.writeUInt32BE(1, 14);
  tiff.writeUInt32BE(26, 18);
  tiff.writeUInt32BE(0, 22);
  // GPS IFD: GPSLatitudeRef = "N" y GPSLatitude = 4/1, 36/1, 35/1 (en 56).
  tiff.writeUInt16BE(2, 26);
  tiff.writeUInt16BE(1, 28);
  tiff.writeUInt16BE(2, 30);
  tiff.writeUInt32BE(2, 32);
  tiff.write("N\0", 36, "latin1");
  tiff.writeUInt16BE(2, 40);
  tiff.writeUInt16BE(5, 42);
  tiff.writeUInt32BE(3, 44);
  tiff.writeUInt32BE(56, 48);
  tiff.writeUInt32BE(0, 52);
  [4, 1, 36, 1, 35, 1].forEach((v, i) => tiff.writeUInt32BE(v, 56 + i * 4));
  return segment(0xe1, Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff, Buffer.from(GPS_SENTINEL, "latin1")]));
}

/** El JPEG de muestra con la ubicación GPS justo después del inicio. */
export function jpegWithGps(base: Buffer = SAMPLE_JPEG): Buffer {
  return Buffer.concat([base.subarray(0, 2), gpsExifSegment(), base.subarray(2)]);
}

/** El JPEG de muestra con otras dimensiones declaradas en su fotograma (SOF0). */
export function jpegWithSize(width: number, height: number): Buffer {
  const copy = Buffer.from(SAMPLE_JPEG);
  const sof = copy.indexOf(Buffer.from([0xff, 0xc0]));
  copy.writeUInt16BE(height, sof + 5);
  copy.writeUInt16BE(width, sof + 7);
  return copy;
}

/** El JPEG de muestra con relleno (APP2) hasta pesar al menos `bytes`. */
export function jpegOfSize(bytes: number): Buffer {
  const parts = [SAMPLE_JPEG.subarray(0, 2)];
  let size = SAMPLE_JPEG.length;
  while (size < bytes) {
    const chunk = segment(0xe2, Buffer.alloc(Math.min(60_000, bytes - size + 10)));
    parts.push(chunk);
    size += chunk.length;
  }
  parts.push(SAMPLE_JPEG.subarray(2));
  return Buffer.concat(parts);
}
