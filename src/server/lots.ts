import "server-only";

import { and, count, eq, inArray, isNull, or, sql, type AnyColumn, type SQL } from "drizzle-orm";

import { PAGE_SIZE } from "@/config/lots";
import { EXPORT_ROLES, WRITE_ROLES } from "@/config/roles";
import { lotResidents, lots, residents } from "@/db/schema";
import type { LotFilters, LotInput } from "@/lib/validation/lot";

import { recordAudit } from "./audit";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { toSafeInteger } from "./db-values";
import { uniqueViolation, UserError } from "./errors";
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
 * vendidos: `null` en uno vendido significa "sin asignar". Solo el nombre:
 * nada de cédula ni teléfono.
 */
export type LotListRow = LotRow & { residentName: string | null };

/** Nombre del residente asignado, solo si el lote está vendido. */
const residentName = sql<string | null>`case when ${lots.status} = 'sold' then ${residents.fullName} end`;

const listColumns = { ...columns, residentName };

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

/**
 * Orden natural de una columna de manzana o lote: 2 antes que 10, y las que
 * empiezan con letra al final (sin número inicial: `nulls last`, que MariaDB no tiene).
 */
export function naturalKey(column: AnyColumn): SQL[] {
  const leadingNumber = sql`cast(nullif(regexp_substr(${column}, '^[0-9]+'), '') as unsigned)`;
  return [sql`${leadingNumber} is null`, leadingNumber, sql`${column}`];
}

/** Orden natural: 2 antes que 10, y las manzanas con letra al final. */
export const naturalOrder = [lots.blockNumber, lots.lotNumber].flatMap(naturalKey);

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

export async function createLot(db: Db, session: ProjectSession, input: LotInput): Promise<string> {
  assertRole(session, WRITE_ROLES);
  return rejectDuplicate(() =>
    inTransaction(db, async (tx) => {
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
      return id;
    }),
  );
}

export async function updateLot(
  db: Db,
  session: ProjectSession,
  lotId: string,
  input: LotInput,
): Promise<void> {
  assertRole(session, WRITE_ROLES);
  const where = and(eq(lots.id, lotId), eq(lots.projectId, session.projectId));
  await rejectDuplicate(() =>
    inTransaction(db, async (tx) => {
      const [current] = await tx.select(columns).from(lots).where(where).for("update");
      if (!current) throw new UserError("El lote no existe en este proyecto.");
      // La fila está bloqueada: se actualiza y se relee (sin cambios, MariaDB informa 0 filas afectadas).
      await tx.update(lots).set(input).where(where);
      const [updated] = await tx.select(columns).from(lots).where(where);
      if (!updated) throw new Error("No se actualizó el lote.");
      if (JSON.stringify(current) === JSON.stringify(updated)) return;
      const { id, ...before } = current;
      const after: Partial<LotRow> = { ...updated };
      delete after.id;
      await recordAudit(tx, session, {
        projectId: session.projectId,
        action: "lot.updated",
        entityType: "lot",
        entityId: id,
        before,
        after,
      });
    }),
  );
}

const CHUNK = 500;

/** Inserta todos los lotes o ninguno, cada uno con su registro en la bitácora. */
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
