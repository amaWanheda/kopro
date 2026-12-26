import "server-only";

import { and, count, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";

import { PAGE_SIZE, type ResidentRelation } from "@/config/lots";
import { EXPORT_ROLES, WRITE_ROLES } from "@/config/roles";
import { adjustments, fees, lotResidents, lots, payments, residents } from "@/db/schema";
import type { CurrentFeeChoice, ExtraFeeChoices } from "@/lib/current-fee";
import { toBogotaDay } from "@/lib/dates";
import type { LotFilters, LotInput, LotResidentChoice } from "@/lib/validation/lot";

import { recordAudit } from "./audit";
import { revokeResidentSessions } from "./auth/resident-sessions";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { toSafeInteger } from "./db-values";
import { uniqueViolation, UserError } from "./errors";
import { balanceSnapshot, type LotBalanceSnapshot } from "./lot-balance";
import { naturalKey, naturalOrder } from "./lot-order";
import { balanceMessage, UNCONFIRMED } from "./lot-release";
import {
  addLotToResident,
  createResidentInTx,
  feeChoices,
  lockActiveResident,
  rejectDuplicate as rejectResidentDuplicate,
} from "./residents";
import { assertRole } from "./session";
import { inTransaction } from "./transaction";

const columns = {
  id: lots.id,
  blockNumber: lots.blockNumber,
  lotNumber: lots.lotNumber,
  areaM2: lots.areaM2,
  location: lots.location,
  status: lots.status,
};

export type LotRow = LotInput & { id: string };

/**
 * Fila del listado y de la exportación. `residentName` solo viene en los lotes
 * vendidos: `null` en uno vendido significa "falta residente" (datos viejos).
 * Solo el nombre: nada de cédula ni teléfono. `residentId`: el residente del
 * lote (para reemplazarlo desde el formulario), venga o no el nombre.
 */
export type LotListRow = LotRow & { residentId: string | null; residentName: string | null };

/** Nombre del residente asignado, solo si el lote está vendido. */
const residentName = sql<string | null>`case when ${lots.status} = 'sold' then ${residents.fullName} end`;

const listColumns = { ...columns, residentId: lotResidents.residentId, residentName };

/** Joins del residente asignado (máximo uno por lote), siempre del mismo proyecto que el lote. */
const lotResidentOn = and(eq(lotResidents.lotId, lots.id), eq(lotResidents.projectId, lots.projectId));
const residentOn = and(
  eq(residents.id, lotResidents.residentId),
  eq(residents.projectId, lots.projectId),
);

/**
 * Orden pedido por la URL. Por residente: primero los vendidos con nombre
 * (A-Z o Z-A), luego los vendidos sin asignar y al final los disponibles.
 */
function orderOf(sort: LotFilters["sort"]): SQL[] {
  if (!sort) return naturalOrder;
  const direction = sort === "-resident" ? sql`desc` : sql`asc`;
  return [
    sql`(${lots.status} <> 'sold')`,
    // MariaDB no tiene `nulls last`: primero los que tienen nombre.
    sql`(${residentName}) is null`,
    sql`lower(${residentName}) ${direction}`,
    ...naturalOrder,
  ];
}

/** Escapa `%`, `_` y la barra invertida para usar el texto tal cual en un `like`. */
function likeContains(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export { naturalKey, naturalOrder } from "./lot-order";

function whereLots(
  projectId: string,
  filters: Omit<LotFilters, "page" | "sort">,
): SQL | undefined {
  const conditions = [eq(lots.projectId, projectId)];
  if (filters.block) conditions.push(eq(lots.blockNumber, filters.block));
  if (filters.location) conditions.push(eq(lots.location, filters.location));
  if (filters.status) conditions.push(eq(lots.status, filters.status));

  // "4-12" busca manzana y lote; "12", los que empiezan por 12. Un texto con
  // letras también busca en el nombre del residente de los lotes vendidos.
  const [first, second] = filters.q
    .split(/[^0-9A-Z]+/)
    .map((part) => part.replace(/^0+/, ""))
    .filter(Boolean);
  let byLot: SQL | undefined;
  if (first && second) {
    byLot = and(eq(lots.blockNumber, first), eq(lots.lotNumber, second));
  } else if (first) {
    // `first` solo tiene dígitos y letras: no lleva comodines de `like`.
    byLot = sql`(${lots.blockNumber} like ${`${first}%`} or ${lots.lotNumber} like ${`${first}%`})`;
  }
  // La intercalación de la base (utf8mb4_unicode_ci) ignora mayúsculas y tildes.
  const byName = /\p{L}/u.test(filters.q) ? sql`${residentName} like ${likeContains(filters.q)}` : undefined;
  if (byLot || byName) conditions.push(or(byLot, byName) ?? sql`false`);
  else if (filters.q) conditions.push(sql`false`);
  return and(...conditions);
}

export async function listLots(
  db: Db,
  session: ProjectSession,
  filters: LotFilters,
): Promise<{ rows: LotListRow[]; total: number; page: number }> {
  const where = whereLots(session.projectId, filters);
  const [totals] = await db
    .select({ total: count() })
    .from(lots)
    .leftJoin(lotResidents, lotResidentOn)
    .leftJoin(residents, residentOn)
    .where(where);
  const total = totals?.total ?? 0;
  const page = Math.min(filters.page, Math.max(1, Math.ceil(total / PAGE_SIZE)));
  const rows = await db
    .select(listColumns)
    .from(lots)
    .leftJoin(lotResidents, lotResidentOn)
    .leftJoin(residents, residentOn)
    .where(where)
    .orderBy(...orderOf(filters.sort))
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);
  return { rows, total, page };
}

/** Todos los lotes del filtro, para exportar. */
export async function exportLots(
  db: Db,
  session: ProjectSession,
  filters: LotFilters,
): Promise<LotListRow[]> {
  assertRole(session, EXPORT_ROLES);
  return db
    .select(listColumns)
    .from(lots)
    .leftJoin(lotResidents, lotResidentOn)
    .leftJoin(residents, residentOn)
    .where(whereLots(session.projectId, filters))
    .orderBy(...orderOf(filters.sort));
}

export async function listBlocks(db: Db, session: ProjectSession): Promise<string[]> {
  const rows = await db
    .select({ block: lots.blockNumber })
    .from(lots)
    .where(eq(lots.projectId, session.projectId))
    .groupBy(lots.blockNumber)
    .orderBy(...naturalKey(lots.blockNumber));
  return rows.map((r) => r.block);
}

export type ProjectTotals = {
  available: number;
  sold: number;
  /** Decimal exacto como texto. */
  areaM2: string;
  residents: number;
};

export async function getProjectTotals(db: Db, session: ProjectSession): Promise<ProjectTotals> {
  const [lotTotals] = await db
    .select({
      available: sql`count(case when ${lots.status} = 'available' then 1 end)`.mapWith(toSafeInteger),
      sold: sql`count(case when ${lots.status} = 'sold' then 1 end)`.mapWith(toSafeInteger),
      // Suma decimal exacta, como texto (nunca float).
      areaM2: sql<string>`cast(coalesce(sum(${lots.areaM2}), 0) as char)`,
    })
    .from(lots)
    .where(eq(lots.projectId, session.projectId));
  const [residentTotals] = await db
    .select({ total: count() })
    .from(residents)
    .where(and(eq(residents.projectId, session.projectId), isNull(residents.deletedAt)));
  return {
    available: lotTotals?.available ?? 0,
    sold: lotTotals?.sold ?? 0,
    areaM2: lotTotals?.areaM2 ?? "0",
    residents: residentTotals?.total ?? 0,
  };
}

const DUPLICATE = "Ya existe un lote con esa manzana y ese número en el proyecto.";

async function rejectDuplicate<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (uniqueViolation(error) === "lots_project_block_lot_unique") {
      throw new UserError(DUPLICATE, "lotNumber");
    }
    throw error;
  }
}

/** Residente que se asigna al guardar el lote, y lo necesario para hacerlo. */
export type LotResidentOptions = {
  /** Sin él (o `none`), el lote no recibe residente: entonces no puede quedar vendido sin uno. */
  resident?: LotResidentChoice;
  /**
   * Residente que el formulario vio en el lote (`null`: ninguno). Si al
   * guardar es otro, no se reemplaza. Sin él no se compara.
   */
  expectedResidentId?: string | null;
  /** Cuota ordinaria del mes en curso del lote, si el mes ya está generado. */
  currentFee?: CurrentFeeChoice;
  /** Elección de cada extraordinaria del mes en curso ya creada, por su definición. */
  extraFees?: ExtraFeeChoices;
  /** Secreto del hash de la cédula: solo para un residente nuevo. */
  secret?: string;
  now?: Date;
};

const RESIDENT_REQUIRED = "Un lote con propietario debe tener un residente. Agrega el residente para continuar.";
const RESIDENT_ONLY_SOLD = "Para asignarle un residente, deja el lote con propietario.";
const RESIDENT_CHANGED =
  "El residente de este lote cambió mientras editabas. Cierra el formulario y vuelve a abrirlo.";

type AssignChoice = Exclude<LotResidentChoice, { residentMode: "none" }>;
type Holder = { residentId: string; relation: ResidentRelation };

/** Residente del lote (como máximo uno), dentro del proyecto. */
async function lotHolder(db: Db, projectId: string, lotId: string, lock: boolean): Promise<Holder | null> {
  const query = db
    .select({ residentId: lotResidents.residentId, relation: lotResidents.relation })
    .from(lotResidents)
    .where(and(eq(lotResidents.projectId, projectId), eq(lotResidents.lotId, lotId)));
  const [holder] = await (lock ? query.for("update") : query);
  return holder ?? null;
}

/**
 * Asigna al lote ya guardado (y vendido) el residente elegido, en la
 * transacción de quien llama. Si tenía otro, lo reemplaza: el lote sigue
 * vendido, al anterior se le cierran las sesiones con ese lote y queda auditado.
 */
async function assignLotResident(
  tx: Db,
  session: ProjectSession,
  lotId: string,
  holder: Holder | null,
  choice: AssignChoice,
  { currentFee, extraFees, secret, now = new Date() }: LotResidentOptions,
): Promise<void> {
  const { projectId } = session;
  if (choice.residentMode === "existing" && holder?.residentId === choice.residentId) return;
  if (holder) {
    await revokeResidentSessions(tx, { projectId, residentId: holder.residentId, lotIds: [lotId] });
    await tx.delete(lotResidents).where(and(eq(lotResidents.projectId, projectId), eq(lotResidents.lotId, lotId)));
    await recordAudit(tx, session, {
      projectId,
      action: "lot.unassigned",
      entityType: "lot",
      entityId: lotId,
      before: { status: "sold", residentId: holder.residentId, relation: holder.relation },
      // Se reemplaza en la misma operación: el lote nunca queda vendido sin residente.
      after: { status: "sold", residentId: null, replaced: true },
    });
  }
  const feeOptions = feeChoices(now, currentFee, extraFees);
  if (choice.residentMode === "existing") {
    await addLotToResident(tx, session, choice.residentId, { lotId, relation: choice.relation }, feeOptions);
    return;
  }
  if (!secret) throw new Error("Falta el secreto de la cédula para crear el residente.");
  const { fullName, cedula, phone, email, consentDate, consentChannel, relation } = choice;
  await createResidentInTx(
    tx,
    { session, secret, now },
    { fullName, cedula, phone, email, consentDate, consentChannel, lots: [{ lotId, relation }] },
    currentFee,
    extraFees,
  );
}

/** Errores de unicidad del lote y del residente nuevo, con su mensaje. */
const rejectDuplicates = <T>(work: () => Promise<T>) => rejectDuplicate(() => rejectResidentDuplicate(work));

/**
 * Comprueba la regla "un lote vendido siempre tiene residente" antes de
 * escribir. Devuelve el residente que se asignará, o null.
 */
function residentToAssign(
  status: LotInput["status"],
  holder: Holder | null,
  { resident, expectedResidentId }: LotResidentOptions,
): AssignChoice | null {
  const choice = resident && resident.residentMode !== "none" ? resident : null;
  if (choice && status !== "sold") throw new UserError(RESIDENT_ONLY_SOLD, "status");
  if (choice && expectedResidentId !== undefined && (holder?.residentId ?? null) !== expectedResidentId) {
    throw new UserError(RESIDENT_CHANGED);
  }
  if (status === "sold" && !holder && !choice) throw new UserError(RESIDENT_REQUIRED, "residentMode");
  return choice;
}

/** Crea un lote. Si queda vendido, con su residente, en la misma transacción. */
export async function createLot(
  db: Db,
  session: ProjectSession,
  input: LotInput,
  options: LotResidentOptions = {},
): Promise<string> {
  assertRole(session, WRITE_ROLES);
  return rejectDuplicates(() =>
    inTransaction(db, async (tx) => {
      const choice = residentToAssign(input.status, null, options);
      // Primero el residente y luego el lote, como en Residentes: dos cambios a la vez no se bloquean.
      if (choice?.residentMode === "existing") await lockActiveResident(tx, session.projectId, choice.residentId);
      // MariaDB no tiene `returning` en Drizzle: el id se genera aquí y se relee la fila
      // (con los valores tal como quedaron guardados, p. ej. el área con dos decimales).
      const newId = crypto.randomUUID();
      await tx.insert(lots).values({ ...input, id: newId, projectId: session.projectId });
      const [created] = await tx.select(columns).from(lots).where(eq(lots.id, newId));
      if (!created) throw new Error("No se creó el lote.");
      const { id, ...after } = created;
      await recordAudit(tx, session, {
        projectId: session.projectId,
        action: "lot.created",
        entityType: "lot",
        entityId: id,
        after,
      });
      if (choice) await assignLotResident(tx, session, id, null, choice, options);
      return id;
    }),
  );
}

/** Avisos que la administración confirma antes de guardar la edición de un lote. */
export const LOT_UPDATE_WARNING_KINDS = ["identity", "balance"] as const;
export type LotUpdateWarningKind = (typeof LOT_UPDATE_WARNING_KINDS)[number];

export type LotUpdateWarning =
  /** Cambia la manzana o el número de un lote con residente o con movimientos. */
  | { kind: "identity"; message: string }
  /** Pasa de vendido a disponible (sin residente) con deuda, saldo a favor o saldo sin calcular. */
  | { kind: "balance"; message: string; balance: LotBalanceSnapshot };

const WITH_RESIDENT =
  "Este lote tiene un residente asignado. Quítalo en Residentes antes de dejarlo sin propietario.";
const KEPT = "Las cuotas y los pagos se conservan.";

/** ¿Hay al menos una fila del lote en la tabla? Siempre dentro del proyecto. */
async function hasRows(
  db: Db,
  table: typeof fees | typeof payments | typeof adjustments,
  projectId: string,
  lotId: string,
): Promise<boolean> {
  const rows = await db
    .select({ one: sql`1` })
    .from(table)
    .where(and(eq(table.projectId, projectId), eq(table.lotId, lotId)))
    .limit(1);
  return rows.length > 0;
}

/**
 * Revisa una edición sobre el lote tal como está (`current`) y devuelve sus
 * avisos. Lanza `UserError` (campo `status`) si un lote vendido con residente
 * pasaría a disponible: el residente se quita en Residentes. Única fuente de
 * la regla: la usan la vista previa y `updateLot`, dentro de su transacción.
 */
async function lotUpdateWarnings(
  db: Db,
  projectId: string,
  current: LotRow,
  input: LotInput,
  asOf: string,
  hasResident: boolean,
): Promise<LotUpdateWarning[]> {

  const releases = current.status === "sold" && input.status === "available";
  if (releases && hasResident) throw new UserError(WITH_RESIDENT, "status");

  const warnings: LotUpdateWarning[] = [];
  const renamed = current.blockNumber !== input.blockNumber || current.lotNumber !== input.lotNumber;
  if (renamed) {
    const hasMovements =
      (await hasRows(db, fees, projectId, current.id)) ||
      (await hasRows(db, payments, projectId, current.id)) ||
      (await hasRows(db, adjustments, projectId, current.id));
    if (hasResident) {
      warnings.push({
        kind: "identity",
        message: `El residente tendrá que ingresar con la manzana y el lote nuevos. ${KEPT}`,
      });
    } else if (hasMovements) {
      warnings.push({ kind: "identity", message: KEPT });
    }
  }
  if (releases) {
    const balance = await balanceSnapshot(db, projectId, current.id, asOf);
    const message = balanceMessage(balance);
    if (message) warnings.push({ kind: "balance", message, balance });
  }
  return warnings;
}

const NOT_IN_PROJECT = "El lote no existe en este proyecto.";

/** Avisos de una edición, sin escribir nada. Lanza el mismo error que `updateLot` si está bloqueada. */
export async function previewLotUpdate(
  db: Db,
  session: ProjectSession,
  lotId: string,
  input: LotInput,
  now: Date = new Date(),
): Promise<LotUpdateWarning[]> {
  assertRole(session, WRITE_ROLES);
  const [current] = await db
    .select(columns)
    .from(lots)
    .where(and(eq(lots.id, lotId), eq(lots.projectId, session.projectId)));
  if (!current) throw new UserError(NOT_IN_PROJECT);
  const holder = await lotHolder(db, session.projectId, lotId, false);
  return lotUpdateWarnings(db, session.projectId, current, input, toBogotaDay(now), holder !== null);
}

/**
 * Edita un lote. Recalcula los avisos con el lote bloqueado: si alguno no
 * viene en `accepted`, no guarda nada (la regla no depende del formulario).
 * Si queda vendido sin residente, exige el residente elegido y lo asigna (o
 * reemplaza al que tenía) en la misma transacción: si algo falla, no cambia nada.
 */
export async function updateLot(
  db: Db,
  session: ProjectSession,
  lotId: string,
  input: LotInput,
  options: LotResidentOptions & { accepted?: readonly LotUpdateWarningKind[] } = {},
): Promise<void> {
  assertRole(session, WRITE_ROLES);
  const { accepted = [], now = new Date() } = options;
  const { projectId } = session;
  const where = and(eq(lots.id, lotId), eq(lots.projectId, projectId));
  await rejectDuplicates(() =>
    inTransaction(db, async (tx) => {
      // Primero el residente y luego el lote, como en Residentes: dos cambios a la vez no se bloquean.
      const chosen = options.resident;
      if (chosen?.residentMode === "existing") await lockActiveResident(tx, projectId, chosen.residentId);
      const [current] = await tx.select(columns).from(lots).where(where).for("update");
      if (!current) throw new UserError(NOT_IN_PROJECT);
      // Con el lote bloqueado, una asignación o una retirada simultánea espera o ya se ve aquí.
      const holder = await lotHolder(tx, projectId, lotId, true);
      const choice = residentToAssign(input.status, holder, options);
      const warnings = await lotUpdateWarnings(tx, projectId, current, input, toBogotaDay(now), holder !== null);
      if (warnings.some((w) => !accepted.includes(w.kind))) throw new UserError(UNCONFIRMED);
      // La fila está bloqueada: se actualiza y se relee (sin cambios, MariaDB informa 0 filas afectadas).
      await tx.update(lots).set(input).where(where);
      const [updated] = await tx.select(columns).from(lots).where(where);
      if (!updated) throw new Error("No se actualizó el lote.");
      if (JSON.stringify(current) !== JSON.stringify(updated)) {
        const { id, ...before } = current;
        const after: Partial<LotRow> = { ...updated };
        delete after.id;
        await recordAudit(tx, session, {
          projectId,
          action: "lot.updated",
          entityType: "lot",
          entityId: id,
          before,
          after,
        });
      }
      if (choice) await assignLotResident(tx, session, lotId, holder, choice, { ...options, now });
    }),
  );
}

const CHUNK = 500;

/**
 * Inserta todos los lotes o ninguno, cada uno con su registro en la bitácora.
 * Siempre como disponibles: la importación no trae residentes y un lote
 * vendido no puede quedar sin uno. Pasan a vendido al asignarles residente.
 */
export async function insertImportedLots(
  db: Db,
  session: ProjectSession,
  rows: LotInput[],
): Promise<void> {
  assertRole(session, WRITE_ROLES);
  try {
    await inTransaction(db, async (tx) => {
      for (let i = 0; i < rows.length; i += CHUNK) {
        const chunk = rows.slice(i, i + CHUNK).map((r) => ({
          ...r,
          status: "available" as const,
          id: crypto.randomUUID(),
          projectId: session.projectId,
        }));
        await tx.insert(lots).values(chunk);
        // Releídos en el orden del archivo, con los valores guardados.
        const saved = new Map(
          (
            await tx
              .select(columns)
              .from(lots)
              .where(
                inArray(
                  lots.id,
                  chunk.map((r) => r.id),
                ),
              )
          ).map((r) => [r.id, r]),
        );
        const created = chunk.flatMap((r) => saved.get(r.id) ?? []);
        if (created.length !== chunk.length) throw new Error("No se crearon todos los lotes.");
        await recordAudit(
          tx,
          session,
          ...created.map(({ id, ...after }) => ({
            projectId: session.projectId,
            action: "lot.created",
            entityType: "lot" as const,
            entityId: id,
            after: { ...after, source: "import" },
          })),
        );
      }
    });
  } catch (error) {
    if (uniqueViolation(error) === "lots_project_block_lot_unique") {
      throw new UserError("Alguien creó uno de estos lotes mientras revisabas. Vuelve a revisar el archivo.");
    }
    throw error;
  }
}

/** Claves `manzana-lote` que ya existen en el proyecto. */
export async function existingLotKeys(db: Db, session: ProjectSession): Promise<Set<string>> {
  const rows = await db
    .select({ block: lots.blockNumber, lot: lots.lotNumber })
    .from(lots)
    .where(eq(lots.projectId, session.projectId));
  return new Set(rows.map((r) => `${r.block}-${r.lot}`));
}
