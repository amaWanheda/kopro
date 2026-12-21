import "server-only";

import { parse } from "csv-parse/sync";
import { readSheet } from "read-excel-file/node";

import { IMPORT_MAX_BYTES } from "@/config/lots";

import { UserError } from "./errors";

/** Una celda tal como la entrega el lector de Excel o de CSV. */
export type Cell = string | number | boolean | Date | null;

/** Sin tildes, espacios ni signos: `Área (m²)` → `aream2`. */
export function normalize(cell: Cell | undefined): string {
  return String(cell ?? "")
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]/gu, "")
    .toLowerCase();
}

/** Excel guarda 120,3 como 120.30000000000001: se quita solo ese residuo, sin redondear datos. */
export function cellText(cell: Cell | undefined): string {
  if (typeof cell !== "number") return String(cell ?? "").trim();
  const rounded = cell.toFixed(2);
  return Math.abs(Number(rounded) - cell) < 1e-6 ? rounded.replace(/\.?0+$/, "") : String(cell);
}

export function isBlank(row: readonly Cell[]): boolean {
  return row.every((c) => cellText(c) === "");
}

function startsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((b, i) => bytes[i] === b);
}

/** Lee la primera hoja de un .xlsx o un CSV. El tipo se decide por el contenido, no por el nombre. */
export async function readTable(bytes: Uint8Array): Promise<Cell[][]> {
  if (bytes.length === 0) throw new UserError("El archivo está vacío.");
  if (bytes.length > IMPORT_MAX_BYTES) {
    throw new UserError("El archivo supera 900 KB. Quita hojas o imágenes, o divídelo.");
  }
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0])) {
    throw new UserError("Los archivos .xls antiguos no se admiten. Guárdalo como .xlsx o CSV.");
  }
  if (startsWith(bytes, [0x50, 0x4b])) {
    try {
      return await readSheet(Buffer.from(bytes));
    } catch {
      throw new UserError("No pudimos leer el archivo de Excel. Guárdalo de nuevo como .xlsx o CSV.");
    }
  }

  if (bytes.includes(0)) throw new UserError("El archivo debe ser .xlsx o CSV.");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Excel en Windows guarda los CSV en esta codificación.
    text = new TextDecoder("windows-1252").decode(bytes);
  }
  const headerLine = text.split(/\r?\n/).find((line) => line.trim() !== "") ?? "";
  const count = (separator: string) => headerLine.split(separator).length;
  const delimiter = [";", "\t", ","].reduce((best, s) => (count(s) > count(best) ? s : best));
  try {
    const rows: string[][] = parse(text, {
      bom: true,
      delimiter,
      relax_column_count: true,
      skip_empty_lines: false,
    });
    return rows;
  } catch {
    throw new UserError("No pudimos leer el CSV. Revisa las comillas y los separadores.");
  }
}
