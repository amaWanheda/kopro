import "server-only";

import { IMPORT_MAX_ROWS, type LotLocation, type LotStatus } from "@/config/lots";
import { WRITE_ROLES } from "@/config/roles";
import { lotSchema, type LotInput } from "@/lib/validation/lot";

import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { UserError } from "./errors";
import { existingLotKeys, insertImportedLots } from "./lots";
import { assertRole } from "./session";
import { cellText, isBlank, normalize, readTable, type Cell } from "./table-file";

export { readTable };

export type ImportError = { row: number; message: string };
export type ImportReview = {
  /** Filas con datos, sin contar el encabezado. */
  total: number;
  /** Siempre disponibles: la importación no crea lotes vendidos sin residente. */
  valid: LotInput[];
  errors: ImportError[];
  /** Filas marcadas como vendidas que entran como disponibles (el resumen lo indica). */
  soldAsAvailable: number;
};

const REQUIRED = { blockNumber: "manzana", lotNumber: "lote", areaM2: "área m²", location: "ubicación", status: "estado" } as const;
type Column = keyof typeof REQUIRED;

const HEADERS: Record<string, Column> = {
  manzana: "blockNumber",
  mz: "blockNumber",
  lote: "lotNumber",
  lt: "lotNumber",
  area: "areaM2",
  aream2: "areaM2",
  ubicacion: "location",
  estado: "status",
};
const LOCATIONS: Record<string, LotLocation> = {
  esquinero: "corner",
  esquinera: "corner",
  medianero: "middle",
  medianera: "middle",
};
const STATUSES: Record<string, LotStatus> = {
  conpropietario: "sold",
  sinpropietario: "available",
  // Excel anteriores al cambio de nombre del estado.
  disponible: "available",
  vendido: "sold",
  vendida: "sold",
};

/** Valida las filas una por una. `existing`: claves `manzana-lote` ya creadas en el proyecto. */
export function reviewRows(matrix: readonly (readonly Cell[])[], existing: ReadonlySet<string>): ImportReview {
  const headerIndex = matrix.findIndex((row) => !isBlank(row));
  const header = matrix[headerIndex];
  if (!header) throw new UserError("El archivo está vacío.");

  const positions = new Map<Column, number>();
  header.forEach((cell, i) => {
    const column = HEADERS[normalize(cell)];
    if (!column) return;
    if (positions.has(column)) {
      throw new UserError(`La columna "${REQUIRED[column]}" está repetida.`);
    }
    positions.set(column, i);
  });
  const missing = (Object.keys(REQUIRED) as Column[]).filter((c) => !positions.has(c));
  if (missing.length > 0) {
    throw new UserError(`Faltan columnas en la primera fila: ${missing.map((c) => REQUIRED[c]).join(", ")}.`);
  }

  const review: ImportReview = { total: 0, valid: [], errors: [], soldAsAvailable: 0 };
  const seen = new Map<string, number>();
  for (let i = headerIndex + 1; i < matrix.length; i++) {
    const cells = matrix[i];
    if (!cells || isBlank(cells)) continue;
    review.total++;
    if (review.total > IMPORT_MAX_ROWS) {
      throw new UserError(`El archivo tiene más de ${IMPORT_MAX_ROWS} filas. Divídelo en varios.`);
    }
    const row = i + 1;
    const at = (column: Column) => cells[positions.get(column) ?? -1];
    const parsed = lotSchema.safeParse({
      blockNumber: cellText(at("blockNumber")),
      lotNumber: cellText(at("lotNumber")),
      areaM2: cellText(at("areaM2")),
      location: LOCATIONS[normalize(at("location"))],
      status: STATUSES[normalize(at("status"))],
    });
    if (!parsed.success) {
      const messages = new Set(parsed.error.issues.map((issue) => issue.message));
      review.errors.push({ row, message: [...messages].join(" ") });
      continue;
    }
    const { blockNumber, lotNumber } = parsed.data;
    const key = `${blockNumber}-${lotNumber}`;
    const label = `La manzana ${blockNumber}, lote ${lotNumber}`;
    const first = seen.get(key);
    if (first !== undefined) {
      review.errors.push({ row, message: `${label} está repetida: ya aparece en la fila ${first}.` });
      continue;
    }
    seen.set(key, row);
    if (existing.has(key)) {
      review.errors.push({ row, message: `${label} ya existe en el proyecto.` });
      continue;
    }
    // Un lote vendido siempre tiene residente: entra disponible y pasa a vendido al asignárselo.
    if (parsed.data.status === "sold") review.soldAsAvailable++;
    review.valid.push({ ...parsed.data, status: "available" });
  }
  if (review.total === 0) throw new UserError("El archivo no tiene filas de lotes.");
  return review;
}

export async function reviewLotFile(
  db: Db,
  session: ProjectSession,
  bytes: Uint8Array,
): Promise<ImportReview> {
  assertRole(session, WRITE_ROLES);
  return reviewRows(await readTable(bytes), await existingLotKeys(db, session));
}

/**
 * Vuelve a leer y validar el archivo (no se confía en lo que mostró la vista
 * previa) e importa solo las filas válidas, todas o ninguna.
 */
export async function importLotFile(
  db: Db,
  session: ProjectSession,
  bytes: Uint8Array,
  expectedValid: number,
): Promise<{ imported: number; soldAsAvailable: number }> {
  const review = await reviewLotFile(db, session, bytes);
  if (review.valid.length !== expectedValid) {
    throw new UserError("El resultado cambió desde la vista previa. Vuelve a revisar el archivo.");
  }
  if (review.valid.length === 0) throw new UserError("No hay filas válidas para importar.");
  await insertImportedLots(db, session, review.valid);
  return { imported: review.valid.length, soldAsAvailable: review.soldAsAvailable };
}
