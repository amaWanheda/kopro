import "server-only";

import { createHash, randomUUID } from "node:crypto";

import { and, eq, exists, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import writeXlsxFile from "write-excel-file/node";

import { IMPORT_MAX_ROWS, type LotStatus } from "@/config/lots";
import { WRITE_ROLES } from "@/config/roles";
import { fees, lotResidents, lots, projects, residents } from "@/db/schema";
import { parseCurrentFeeCell, periodOf, type CurrentFeeChoice, type ExtraFeeChoices } from "@/lib/current-fee";
import { toBogotaDay } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import { lotPart } from "@/lib/validation/login";
import {
  cedulaSchema,
  fullNameSchema,
  optionalEmailSchema,
  phoneSchema,
} from "@/lib/validation/resident";

import { currentMonthFees, referenceExtraFees, referenceFees, type ReferenceExtraFee, type ReferenceFee } from "./assignment-fees";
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
  /** Columna «cuota_mes_actual»; vacía = sin decidir (se elige en la pantalla antes de importar). */
  currentFee?: CurrentFeeChoice;
  /** Columna «cuota_extraordinaria_mes_actual», para todas las extraordinarias del mes; vacía = sin decidir. */
  extraFee?: CurrentFeeChoice;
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
  /** Cuota del mes en curso ya generada para los demás lotes, o null. */
  currentFee: ReferenceFee | null;
  /**
   * Lotes sin decidir de la ordinaria del mes en curso: les falta y su celda de
   * «cuota_mes_actual» está vacía. La administración elige por todos antes de importar.
   */
  currentFeePending: number;
  /** Extraordinarias del mes en curso ya creadas, con su nota, su valor y los lotes sin decidir de cada una. */
  currentExtraFees: (ReferenceExtraFee & { pendingLots: number })[];
};

/** Lo que la vista previa ve de un archivo, con el día y la huella de las cuotas que vio. */
export type ResidentFileReview = ResidentImportReview & {
  /** Día de la revisión en Colombia. */
  today: string;
  /** Huella de las cuotas desde el mes en curso: si cambia antes de importar, hay que revisar de nuevo. */
  feesToken: string;
};

/**
 * Elección de la pantalla para los lotes sin decidir: una para la ordinaria del
 * mes en curso y una por cada extraordinaria del mes (por su definición).
 */
export type ImportFeeChoices = { ordinary?: CurrentFeeChoice; extraordinary?: ExtraFeeChoices };

export const IMPORT_FEE_CHOICE_REQUIRED = "Elige qué hacer con las cuotas del mes en curso para continuar.";
export const IMPORT_FEES_CHANGED =
  "Las cuotas del mes en curso cambiaron desde la revisión (se creó o corrigió una, o cambió el mes). Vuelve a revisar el archivo.";

/** Lo que la revisión necesita saber del proyecto. Claves `manzana-lote`. */
export type ImportContext = {
  lots: ReadonlyMap<
    string,
    {
      id: string;
      status: LotStatus;
      hasResident: boolean;
      /** Cuotas del mes en curso que el lote ya tiene (de una venta anterior): no se preguntan. */
      currentFees?: { ordinary: boolean; extraordinary: ReadonlySet<string> };
    }
  >;
  /** Hash de la cédula → ya hay un residente con ella en el proyecto. */
  hasDocument: (cedula: string) => boolean;
  /** Cuota del mes en curso ya generada para los demás lotes, si la hay. */
  currentFee?: ReferenceFee | null;
  /** Extraordinarias del mes en curso ya creadas, si las hay. */
  currentExtraFees?: readonly ReferenceExtraFee[];
};

const COLUMNS = {
  fullName: "nombre",
  cedula: "cédula",
  phone: "teléfono",
  email: "correo",
  blockNumber: "manzana",
  lotNumber: "lote",
  currentFee: "cuota_mes_actual",
  extraFee: "cuota_extraordinaria_mes_actual",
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
  cuotaextraordinariamesactual: "extraFee",
  cuotaextraordinariadelmesactual: "extraFee",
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
    currentFee: context.currentFee ?? null,
    currentFeePending: 0,
    currentExtraFees: (context.currentExtraFees ?? []).map((e) => ({ ...e, pendingLots: 0 })),
  };
  // Un monto manual se aplica a todas las extraordinarias del mes: no puede superar la menor.
  const smallestExtra = review.currentExtraFees.reduce<number | null>(
    (min, e) => (min === null || e.amount < min ? e.amount : min),
    null,
  );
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
    const extraFee = parseCurrentFeeCell(at("extraFee"), COLUMNS.extraFee);
    if (extraFee && "error" in extraFee) messages.push(extraFee.error);
    else if (extraFee?.option === "manual" && smallestExtra !== null && extraFee.amount > smallestExtra) {
      messages.push(
        `La cuota extraordinaria de este mes no puede superar la completa (${formatCOP(smallestExtra)}${review.currentExtraFees.length > 1 ? ", la menor del mes" : ""}).`,
      );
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
    // Celda vacía = sin decidir: cuenta solo si el lote no tiene ya esa cuota del mes.
    const choice = currentFee && !("error" in currentFee) ? currentFee : undefined;
    if (!choice && context.currentFee && !lot.currentFees?.ordinary) review.currentFeePending++;
    const extraChoice = extraFee && !("error" in extraFee) ? extraFee : undefined;
    if (!extraChoice) {
      for (const extra of review.currentExtraFees) {
        if (!lot.currentFees?.extraordinary.has(extra.id)) extra.pendingLots++;
      }
    }
    const planned: PlannedLot = { lotId: lot.id, blockNumber: data.blockNumber, lotNumber: data.lotNumber, row };
    if (choice) planned.currentFee = choice;
    if (extraChoice) planned.extraFee = extraChoice;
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
  const current = await currentMonthFees(db, projectId, today);
  // Cuotas del mes en curso que cada lote ya tiene (un vendido sin residente, de una venta anterior).
  const owned =
    current.ordinary || current.extraordinary.length > 0
      ? await db
          .select({ lotId: fees.lotId, kind: fees.kind, definitionId: fees.extraordinaryFeeId })
          .from(fees)
          .where(and(eq(fees.projectId, projectId), eq(fees.period, current.period)))
      : [];
  const ownedBy = new Map<string, { ordinary: boolean; extraordinary: Set<string> }>();
  for (const fee of owned) {
    const entry = ownedBy.get(fee.lotId) ?? { ordinary: false, extraordinary: new Set<string>() };
    if (fee.kind === "ordinary") entry.ordinary = true;
    if (fee.kind === "extraordinary" && fee.definitionId) entry.extraordinary.add(fee.definitionId);
    ownedBy.set(fee.lotId, entry);
  }
  return {
    lots: new Map(
      projectLots.map((l) => [`${l.blockNumber}-${l.lotNumber}`, { ...l, currentFees: ownedBy.get(l.id) }]),
    ),
    hasDocument: (cedula) => hashes.has(hashDocument(secret, cedula)),
    currentFee: current.ordinary,
    currentExtraFees: current.extraordinary,
  };
}

type Deps = { db: Db; session: ProjectSession; secret: string; now?: Date };

/**
 * Huella de las cuotas desde el mes en curso (ordinarias y extraordinarias,
 * con su valor y su nota) y del propio mes. Con `lock`, lectura con bloqueo.
 */
async function currentFeesToken(db: Db, projectId: string, today: string, lock = false): Promise<string> {
  const period = periodOf(today);
  const [ordinary, extraordinary] = [
    await referenceFees(db, projectId, period, lock),
    await referenceExtraFees(db, projectId, period, lock),
  ];
  const state = {
    period,
    ordinary: ordinary.map((f) => [f.period, f.amount]),
    extraordinary: extraordinary.map((f) => [f.id, f.period, f.amount, f.note]),
  };
  return createHash("sha256").update(JSON.stringify(state)).digest("hex");
}

export async function reviewResidentFile(
  { db, session, secret, now = new Date() }: Deps,
  bytes: Uint8Array,
): Promise<ResidentFileReview> {
  assertRole(session, WRITE_ROLES);
  const today = toBogotaDay(now);
  const context = await loadContext(db, session, secret, today);
  const feesToken = await currentFeesToken(db, session.projectId, today);
  return { ...reviewResidentRows(await readTable(bytes), context), today, feesToken };
}

/** Lo que falta elegir en la pantalla: la ordinaria o alguna extraordinaria con lotes sin decidir. */
function missingChoices(review: ResidentImportReview, choices: ImportFeeChoices): boolean {
  if (review.currentFee && review.currentFeePending > 0 && !choices.ordinary) return true;
  return review.currentExtraFees.some((e) => e.pendingLots > 0 && !choices.extraordinary?.[e.id]);
}

export const countLots = (review: Pick<ResidentImportReview, "residents">) =>
  review.residents.reduce((sum, r) => sum + r.lots.length, 0);

/**
 * Vuelve a leer y validar el archivo (no se confía en la vista previa) e
 * importa todo o nada: solo si ninguna fila tiene errores y está elegido qué
 * hacer con cada cuota del mes en curso de los lotes sin decidir. Dentro de la
 * transacción se bloquea el proyecto, se comprueba que las cuotas no cambiaron
 * desde la revisión (`feesToken`) y cada lote se vuelve a comprobar bloqueado.
 */
export async function importResidentFile(
  deps: Deps,
  bytes: Uint8Array,
  expected: { residents: number; lots: number; feesToken: string },
  choices: ImportFeeChoices = {},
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
  if (review.feesToken !== expected.feesToken) throw new UserError(IMPORT_FEES_CHANGED);
  if (missingChoices(review, choices)) throw new UserError(IMPORT_FEE_CHOICE_REQUIRED);
  const { projectId } = session;
  const today = review.today;
  /** Elección de la celda; si está vacía, la de la pantalla. Sin ninguna, no se importa nada. */
  const decide = (cell: CurrentFeeChoice | undefined, chosen: CurrentFeeChoice | undefined): CurrentFeeChoice => {
    const choice = cell ?? chosen;
    if (!choice) throw new UserError(IMPORT_FEE_CHOICE_REQUIRED);
    return choice;
  };

  await rejectDuplicate(() =>
    inTransaction(db, async (tx) => {
      // Una a la vez con la generación y la corrección de cuotas: si cambiaron desde la revisión, nada.
      await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for("update");
      if ((await currentFeesToken(tx, projectId, today, true)) !== expected.feesToken) {
        throw new UserError(IMPORT_FEES_CHANGED);
      }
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
            today,
            // Solo se consulta si el lote no tiene la cuota del mes: la celda manda; vacía, la elección de la pantalla.
            currentFee: (lotId) => decide(r.lots.find((l) => l.lotId === lotId)?.currentFee, choices.ordinary),
            // «cuota_extraordinaria_mes_actual» vale para todas las extraordinarias del mes.
            extraordinaryFee: (lotId, definitionId) =>
              decide(r.lots.find((l) => l.lotId === lotId)?.extraFee, choices.extraordinary?.[definitionId]),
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
        after: { rows: review.total, ...result, ...importChoicesAudit(review, choices) },
      });
    }),
  );
  return result;
}

/** Resumen sin datos personales de las elecciones del mes en curso, para la bitácora de la importación. */
function importChoicesAudit(review: ResidentImportReview, choices: ImportFeeChoices): Record<string, unknown> {
  if (!review.currentFee && review.currentExtraFees.length === 0) return {};
  const allLots = review.residents.flatMap((r) => r.lots);
  const withAmount = (choice: CurrentFeeChoice) =>
    choice.option === "manual" ? { option: choice.option, amount: choice.amount } : { option: choice.option };
  const ordinary = review.currentFee && review.currentFeePending > 0 ? choices.ordinary : undefined;
  return {
    currentMonth: {
      period: (review.currentFee ?? review.currentExtraFees[0])?.period,
      // Lotes cuya celda del Excel decidió la cuota.
      fromFile: {
        ordinary: review.currentFee ? allLots.filter((l) => l.currentFee).length : 0,
        extraordinary: review.currentExtraFees.length > 0 ? allLots.filter((l) => l.extraFee).length : 0,
      },
      // Elección de la pantalla y a cuántos lotes sin decidir se aplicó.
      chosen: {
        ordinary: ordinary ? { ...withAmount(ordinary), lots: review.currentFeePending } : null,
        extraordinary: review.currentExtraFees.flatMap((e) => {
          const choice = e.pendingLots > 0 ? choices.extraordinary?.[e.id] : undefined;
          return choice ? [{ id: e.id, ...withAmount(choice), lots: e.pendingLots }] : [];
        }),
      },
    },
  };
}

export const TEMPLATE_HEADERS = [
  "Nombre",
  "Cédula",
  "Teléfono",
  "Correo",
  "Manzana",
  "Lote",
  "cuota_mes_actual",
  "cuota_extraordinaria_mes_actual",
];

/** Ayuda de la plantilla (hoja «Ayuda»): una línea por fila. */
export const residentTemplateHelp = [
  "Cómo llenar la hoja «Residentes»",
  "Nombre, Cédula, Manzana y Lote son obligatorios; Teléfono y Correo, opcionales.",
  "Si un residente tiene varios lotes, usa una fila por lote con la misma cédula.",
  "cuota_mes_actual: qué hacer con la cuota ordinaria del mes en curso del lote: completa, proporcional, ninguna o un monto en pesos.",
  "cuota_extraordinaria_mes_actual: lo mismo para todas las cuotas extraordinarias del mes en curso.",
  "Si dejas la celda vacía, elegirás qué aplicar antes de importar.",
];

/**
 * Plantilla vacía: solo los títulos, para no importar datos de ejemplo por
 * error. La ayuda va en otra hoja: la importación lee solo la primera.
 */
export async function residentTemplate(): Promise<Uint8Array> {
  const file = await writeXlsxFile([
    {
      sheet: "Residentes",
      data: [TEMPLATE_HEADERS.map((value) => ({ value, fontWeight: "bold" as const }))],
      columns: [
        { width: 32 },
        { width: 14 },
        { width: 16 },
        { width: 28 },
        { width: 10 },
        { width: 10 },
        { width: 20 },
        { width: 32 },
      ],
    },
    {
      sheet: "Ayuda",
      data: residentTemplateHelp.map((value, i) => [{ value, ...(i === 0 ? { fontWeight: "bold" as const } : {}) }]),
      columns: [{ width: 110 }],
    },
  ]).toBuffer();
  return new Uint8Array(file);
}
