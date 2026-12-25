import "server-only";

import { randomUUID } from "node:crypto";

import { and, eq, exists, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import writeXlsxFile from "write-excel-file/node";

import { IMPORT_MAX_ROWS, type LotStatus } from "@/config/lots";
import { WRITE_ROLES } from "@/config/roles";
import { lotResidents, lots, residents } from "@/db/schema";
import { parseCurrentFeeCell, type CurrentFeeChoice } from "@/lib/current-fee";
import { toBogotaDay } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import { lotPart } from "@/lib/validation/login";
import {
  cedulaSchema,
  fullNameSchema,
  optionalEmailSchema,
  phoneSchema,
} from "@/lib/validation/resident";

import { currentMonthFee, type ReferenceFee } from "./assignment-fees";
import { recordAudit } from "./audit";
import { documentLast4, hashDocument } from "./auth/crypto";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { UserError } from "./errors";
import { lotLabel, rejectDuplicate, syncResidentLots } from "./residents";
import { assertRole } from "./session";
import { cellText, isBlank, normalize, readTable, type Cell } from "./table-file";
import { trySealResidentDocument } from "./crypto/pii";
import { inTransaction } from "./transaction";

export type ImportError = { row: number; message: string };

export type PlannedLot = {
  lotId: string;
  blockNumber: string;
  lotNumber: string;
  row: number;
  /** Columna «cuota_mes_actual»; sin valor se usa «ninguna». */
  currentFee?: CurrentFeeChoice;
};
export type PlannedResident = {
  fullName: string;
  cedula: string;
  phone: string | null;
  email: string | null;
  lots: PlannedLot[];
};
export type ResidentImportReview = {
  /** Filas con datos, sin contar el encabezado. */
  total: number;
  residents: PlannedResident[];
  errors: ImportError[];
  /**
   * Lotes sin «cuota_mes_actual» cuando el mes en curso ya tiene cuota
   * generada: se importan con «ninguna» (la vista previa lo avisa).
   */
  currentFeeDefaulted: number;
  /** Cuota del mes en curso ya generada para los demás lotes, o null. */
  currentFee: ReferenceFee | null;
};

/** Lo que la revisión necesita saber del proyecto. Claves `manzana-lote`. */
export type ImportContext = {
  lots: ReadonlyMap<string, { id: string; status: LotStatus; hasResident: boolean }>;
  /** Hash de la cédula → ya hay un residente con ella en el proyecto. */
  hasDocument: (cedula: string) => boolean;
  /** Cuota del mes en curso ya generada para los demás lotes, si la hay. */
  currentFee?: ReferenceFee | null;
};

const COLUMNS = {
  fullName: "nombre",
  cedula: "cédula",
  phone: "teléfono",
  email: "correo",
  blockNumber: "manzana",
  lotNumber: "lote",
  currentFee: "cuota_mes_actual",
} as const;
type Column = keyof typeof COLUMNS;
/** Teléfono y correo pueden faltar (o venir vacíos): son opcionales. */
const REQUIRED: Column[] = ["fullName", "cedula", "blockNumber", "lotNumber"];

const HEADERS: Record<string, Column> = {
  nombre: "fullName",
  nombres: "fullName",
  nombrecompleto: "fullName",
  cedula: "cedula",
  cc: "cedula",
  documento: "cedula",
  telefono: "phone",
  celular: "phone",
  correo: "email",
  correoelectronico: "email",
  email: "email",
  manzana: "blockNumber",
  mz: "blockNumber",
  lote: "lotNumber",
  lt: "lotNumber",
  cuotamesactual: "currentFee",
  cuotadelmesactual: "currentFee",
};

const rowSchema = z.object({
  fullName: fullNameSchema,
  cedula: cedulaSchema,
  phone: phoneSchema,
  email: optionalEmailSchema,
  blockNumber: lotPart("Falta la manzana."),
  lotNumber: lotPart("Falta el número del lote."),
});

/** Valida cada fila. Varias filas con la misma cédula son un residente con varios lotes. */
export function reviewResidentRows(
  matrix: readonly (readonly Cell[])[],
  context: ImportContext,
): ResidentImportReview {
  const headerIndex = matrix.findIndex((row) => !isBlank(row));
  const header = matrix[headerIndex];
  if (!header) throw new UserError("El archivo está vacío.");

  const positions = new Map<Column, number>();
  header.forEach((cell, i) => {
    const column = HEADERS[normalize(cell)];
    if (!column) return;
    if (positions.has(column)) throw new UserError(`La columna "${COLUMNS[column]}" está repetida.`);
    positions.set(column, i);
  });
  const missing = REQUIRED.filter((c) => !positions.has(c));
  if (missing.length > 0) {
    throw new UserError(`Faltan columnas en la primera fila: ${missing.map((c) => COLUMNS[c]).join(", ")}.`);
  }

  const review: ResidentImportReview = {
    total: 0,
    residents: [],
    errors: [],
    currentFeeDefaulted: 0,
    currentFee: context.currentFee ?? null,
  };
  const lotRows = new Map<string, number>();
  const people = new Map<string, { row: number; resident: PlannedResident }>();
  for (let i = headerIndex + 1; i < matrix.length; i++) {
    const cells = matrix[i];
    if (!cells || isBlank(cells)) continue;
    review.total++;
    if (review.total > IMPORT_MAX_ROWS) {
      throw new UserError(`El archivo tiene más de ${IMPORT_MAX_ROWS} filas. Divídelo en varios.`);
    }
    const row = i + 1;
    const at = (column: Column) => {
      const index = positions.get(column);
      return index === undefined ? "" : cellText(cells[index]);
    };
    const parsed = rowSchema.safeParse({
      fullName: at("fullName"),
      // Excel suele mostrar la cédula con puntos de miles.
      cedula: at("cedula").replace(/[.\s]/g, ""),
      phone: at("phone"),
      email: at("email"),
      blockNumber: at("blockNumber"),
      lotNumber: at("lotNumber"),
    });
    if (!parsed.success) {
      const messages = new Set(parsed.error.issues.map((issue) => issue.message));
      review.errors.push({ row, message: [...messages].join(" ") });
      continue;
    }

    const data = parsed.data;
    const messages: string[] = [];
    const currentFee = parseCurrentFeeCell(at("currentFee"));
    if (currentFee && "error" in currentFee) messages.push(currentFee.error);
    else if (currentFee?.option === "manual" && context.currentFee && currentFee.amount > context.currentFee.amount) {
      messages.push(`La cuota de este mes no puede superar la completa (${formatCOP(context.currentFee.amount)}).`);
    }
    const key = `${data.blockNumber}-${data.lotNumber}`;
    const label = lotLabel(data);
    const lot = context.lots.get(key);
    const firstRow = lotRows.get(key);
    if (firstRow !== undefined) {
      messages.push(`${label} está repetido: ya aparece en la fila ${firstRow}.`);
    } else {
      lotRows.set(key, row);
      if (!lot) messages.push(`${label} no existe en el proyecto.`);
      // Un vendido sin residente (datos viejos) sí se asigna: así se corrige.
      else if (lot.hasResident) messages.push(`${label} ya está asignado a otro residente.`);
    }

    const person = people.get(data.cedula);
    if (context.hasDocument(data.cedula)) {
      messages.push("Ya hay un residente con esa cédula en el proyecto: asígnale el lote desde Residentes.");
    } else if (
      person &&
      (person.resident.fullName !== data.fullName ||
        person.resident.phone !== data.phone ||
        person.resident.email !== data.email)
    ) {
      messages.push(`Esa cédula ya aparece en la fila ${person.row} con otro nombre, teléfono o correo.`);
    }

    if (messages.length > 0 || !lot) {
      review.errors.push({ row, message: messages.join(" ") });
      continue;
    }
    const choice = currentFee && !("error" in currentFee) ? currentFee : undefined;
    if (!choice && context.currentFee) review.currentFeeDefaulted++;
    const planned: PlannedLot = { lotId: lot.id, blockNumber: data.blockNumber, lotNumber: data.lotNumber, row };
    if (choice) planned.currentFee = choice;
    if (person) {
      person.resident.lots.push(planned);
    } else {
      const resident = {
        fullName: data.fullName,
        cedula: data.cedula,
        phone: data.phone,
        email: data.email,
        lots: [planned],
      };
      people.set(data.cedula, { row, resident });
      review.residents.push(resident);
    }
  }
  if (review.total === 0) throw new UserError("El archivo no tiene filas de residentes.");
  return review;
}

async function loadContext(db: Db, session: ProjectSession, secret: string, today: string): Promise<ImportContext> {
  const { projectId } = session;
  const projectLots = await db
    .select({
      id: lots.id,
      blockNumber: lots.blockNumber,
      lotNumber: lots.lotNumber,
      status: lots.status,
      hasResident: exists(
        db
          .select({ one: sql`1` })
          .from(lotResidents)
          .where(and(eq(lotResidents.projectId, lots.projectId), eq(lotResidents.lotId, lots.id))),
      ).mapWith(Boolean),
    })
    .from(lots)
    .where(eq(lots.projectId, projectId));
  const documents = await db
    .select({ hash: residents.documentHash })
    .from(residents)
    // Los dados de baja no cuentan: su cédula se puede volver a importar.
    .where(and(eq(residents.projectId, projectId), isNull(residents.deletedAt)));
  const hashes = new Set(documents.map((d) => d.hash));
  return {
    lots: new Map(projectLots.map((l) => [`${l.blockNumber}-${l.lotNumber}`, l])),
    hasDocument: (cedula) => hashes.has(hashDocument(secret, cedula)),
    currentFee: await currentMonthFee(db, projectId, today),
  };
}

type Deps = { db: Db; session: ProjectSession; secret: string; now?: Date };

export async function reviewResidentFile(
  { db, session, secret, now = new Date() }: Deps,
  bytes: Uint8Array,
): Promise<ResidentImportReview> {
  assertRole(session, WRITE_ROLES);
  const context = await loadContext(db, session, secret, toBogotaDay(now));
  return reviewResidentRows(await readTable(bytes), context);
}

export const countLots = (review: Pick<ResidentImportReview, "residents">) =>
  review.residents.reduce((sum, r) => sum + r.lots.length, 0);

/**
 * Vuelve a leer y validar el archivo (no se confía en la vista previa) e
 * importa todo o nada: solo si ninguna fila tiene errores. Cada lote se
 * vuelve a comprobar bloqueado, dentro de la transacción.
 */
export async function importResidentFile(
  deps: Deps,
  bytes: Uint8Array,
  expected: { residents: number; lots: number },
): Promise<{ residents: number; lots: number }> {
  const { db, session, secret, now = new Date() } = deps;
  const review = await reviewResidentFile({ ...deps, now }, bytes);
  if (review.errors.length > 0) {
    throw new UserError("El archivo tiene filas con errores. Corrígelas y vuelve a revisarlo.");
  }
  const result = { residents: review.residents.length, lots: countLots(review) };
  if (result.residents !== expected.residents || result.lots !== expected.lots) {
    throw new UserError("El resultado cambió desde la vista previa. Vuelve a revisar el archivo.");
  }
  const { projectId } = session;

  await rejectDuplicate(() =>
    inTransaction(db, async (tx) => {
      const importId = randomUUID();
      for (const r of review.residents) {
        // Id generado aquí: MariaDB no tiene `returning` en Drizzle.
        const created = { id: randomUUID() };
        await tx.insert(residents).values({
          id: created.id,
          projectId,
          fullName: r.fullName,
          documentHash: hashDocument(secret, r.cedula),
          documentLast4: documentLast4(r.cedula),
          documentEncrypted: trySealResidentDocument({ projectId, residentId: created.id }, r.cedula),
          phone: r.phone,
          email: r.email,
        });
        const assigned = await syncResidentLots(
          tx,
          session,
          created.id,
          r.lots.map((l) => ({ lotId: l.lotId, relation: "owner" as const })),
          [],
          {
            today: toBogotaDay(now),
            // La importación no pregunta fila a fila: sin la columna, «ninguna».
            currentFee: (lotId) => r.lots.find((l) => l.lotId === lotId)?.currentFee ?? { option: "none" },
          },
        );
        await recordAudit(tx, session, {
          projectId,
          action: "resident.created",
          entityType: "resident",
          entityId: created.id,
          after: {
            fullName: r.fullName,
            hasPhone: r.phone !== null,
            hasEmail: r.email !== null,
            lots: assigned.map((l) => `${l.blockNumber}-${l.lotNumber}:${l.relation}`).sort(),
            // La autorización de datos la da el residente en su primer ingreso al portal.
            dataConsentAt: null,
            source: "import",
            importId,
          },
        });
      }
      await recordAudit(tx, session, {
        projectId,
        action: "resident.imported",
        entityType: "resident_import",
        entityId: importId,
        after: { rows: review.total, ...result },
      });
    }),
  );
  return result;
}

export const TEMPLATE_HEADERS = ["Nombre", "Cédula", "Teléfono", "Correo", "Manzana", "Lote", "cuota_mes_actual"];

/** Plantilla vacía: solo los títulos, para no importar datos de ejemplo por error. */
export async function residentTemplate(): Promise<Uint8Array> {
  const file = await writeXlsxFile(
    [TEMPLATE_HEADERS.map((value) => ({ value, fontWeight: "bold" as const }))],
    {
      sheet: "Residentes",
      columns: [{ width: 32 }, { width: 14 }, { width: 16 }, { width: 28 }, { width: 10 }, { width: 10 }, { width: 20 }],
    },
  ).toBuffer();
  return new Uint8Array(file);
}
