import { crc32, deflateRawSync } from "node:zlib";

/**
 * ZIP de un solo archivo (método deflate), lo que piden los servicios de la DIAN
 * (anexo 6.5.8: un documento por ZIP en el envío síncrono). Formato PKWARE
 * APPNOTE 4.3/4.4: cabecera local, directorio central y fin de directorio.
 */
export function zipSingleFile(name: string, content: Buffer, at: Date): Buffer {
  if (!/^[\x20-\x7e]{1,100}$/.test(name)) throw new Error("Nombre de archivo ZIP no válido.");
  const fileName = Buffer.from(name, "ascii");
  const data = deflateRawSync(content);
  const checksum = crc32(content);
  // Fecha y hora MS-DOS (hora local del archivo; la DIAN no la usa).
  const time = (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | Math.floor(at.getUTCSeconds() / 2);
  const date = ((at.getUTCFullYear() - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate();

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4); // versión necesaria: 2.0 (deflate)
  local.writeUInt16LE(0, 6); // sin banderas
  local.writeUInt16LE(8, 8); // deflate
  local.writeUInt16LE(time, 10);
  local.writeUInt16LE(date, 12);
  local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(fileName.length, 26);
  local.writeUInt16LE(0, 28);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4); // creado por: 2.0
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0, 8);
  central.writeUInt16LE(8, 10);
  central.writeUInt16LE(time, 12);
  central.writeUInt16LE(date, 14);
  central.writeUInt32LE(checksum, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(fileName.length, 28);
  // extra, comentario, disco, atributos internos y externos: 0; desplazamiento de la cabecera local: 0.

  const centralOffset = local.length + fileName.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + fileName.length, 12);
  end.writeUInt32LE(centralOffset, 16);

  return Buffer.concat([local, fileName, data, central, fileName, end]);
}
