import { crc32, deflateRawSync } from "node:zlib";

export type ZipEntry = { name: string; content: Buffer };

/**
 * ZIP (método deflate) en formato PKWARE APPNOTE 4.3/4.4: una cabecera local
 * por archivo, el directorio central y el fin de directorio. La DIAN pide un
 * documento por ZIP en el envío síncrono (anexo 6.5.8, `zipSingleFile`); el
 * paquete del adquiriente lleva el AttachedDocument y su PDF (anexo 9.1).
 */
export function zipFiles(entries: readonly ZipEntry[], at: Date): Buffer {
  if (entries.length === 0 || entries.length > 0xffff) throw new Error("El ZIP debe tener entre 1 y 65535 archivos.");
  const names = new Set<string>();
  // Fecha y hora MS-DOS (hora local del archivo; nadie la usa para validar).
  const time = (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | Math.floor(at.getUTCSeconds() / 2);
  const date = ((at.getUTCFullYear() - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate();

  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    if (!/^[\x20-\x7e]{1,100}$/.test(entry.name) || names.has(entry.name)) throw new Error("Nombre de archivo ZIP no válido.");
    names.add(entry.name);
    const fileName = Buffer.from(entry.name, "ascii");
    const data = deflateRawSync(entry.content);
    const checksum = crc32(entry.content);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // versión necesaria: 2.0 (deflate)
    local.writeUInt16LE(0, 6); // sin banderas
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(entry.content.length, 22);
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
    central.writeUInt32LE(entry.content.length, 24);
    central.writeUInt16LE(fileName.length, 28);
    // extra, comentario, disco, atributos internos y externos: 0.
    central.writeUInt32LE(offset, 42); // desplazamiento de la cabecera local

    locals.push(local, fileName, data);
    centrals.push(central, fileName);
    offset += local.length + fileName.length + data.length;
  }

  const centralSize = centrals.reduce((acc, b) => acc + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, ...centrals, end]);
}

/** ZIP de un solo archivo: lo que piden los servicios de la DIAN (anexo 6.5.8). */
export function zipSingleFile(name: string, content: Buffer, at: Date): Buffer {
  return zipFiles([{ name, content }], at);
}
