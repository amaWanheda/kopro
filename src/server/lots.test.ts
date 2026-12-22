import { describe, expect, it } from "vitest";

import { lotFiltersSchema } from "@/lib/validation/lot";
import {
  sharedPanelDb,
  LOT_1,
  LOT_OTHER_PROJECT,
  P1,
  P2,
  panelSession,
} from "@/test/panel";

import {
  createLot,
  exportLots,
  getProjectTotals,
  insertImportedLots,
  listBlocks,
  listLots,
  updateLot,
} from "./lots";
import { ForbiddenError } from "./session";

const panelDb = sharedPanelDb();

const filters = (input: Record<string, string> = {}) => lotFiltersSchema.parse(input);
const input = {
  blockNumber: "5",
  lotNumber: "1",
  areaM2: "90.5",
  location: "corner",
  status: "available",
} as const;

describe("consultas", () => {
  it("solo ven el proyecto de la sesión, en orden natural", async () => {
    const { db } = await panelDb.fresh();
    const session = panelSession("consejo");
    const { rows, total } = await listLots(db, session, filters());
    expect(total).toBe(3);
    expect(rows.map((r) => `${r.blockNumber}-${r.lotNumber}`)).toEqual(["4-2", "4-12", "10-2"]);
    expect(await listBlocks(db, session)).toEqual(["4", "10"]);
    expect(await getProjectTotals(db, session)).toEqual({
      available: 2,
      sold: 1,
      areaM2: "300.60",
      residents: 0,
    });
    expect(await getProjectTotals(db, panelSession("consejo", P2))).toMatchObject({
      available: 1,
      areaM2: "999.00",
    });
  });

  it.each([
    [{ q: "4-12" }, ["4-12"]],
    [{ q: " 04 / 012 " }, ["4-12"]],
    [{ q: "2" }, ["4-2", "10-2"]],
    [{ q: "%" }, []],
    [{ block: "4", status: "available" }, ["4-2"]],
    [{ location: "corner" }, ["4-12"]],
    [{ block: "'; drop", page: "x" }, ["4-2", "4-12", "10-2"]],
    [{ page: "99" }, ["4-2", "4-12", "10-2"]],
  ])("filtra con %j", async (query, expected) => {
    const { db } = await panelDb.fresh();
    const { rows } = await listLots(db, panelSession("admin"), filters(query));
    expect(rows.map((r) => `${r.blockNumber}-${r.lotNumber}`)).toEqual(expected);
  });

  it("pagina en el servidor", async () => {
    const { db } = await panelDb.fresh();
    const session = panelSession("admin");
    await insertImportedLots(
      db,
      session,
      Array.from({ length: 30 }, (_, i) => ({ ...input, lotNumber: String(i + 1) })),
    );
    const second = await listLots(db, session, filters({ page: "2" }));
    expect(second).toMatchObject({ total: 33, page: 2 });
    expect(second.rows).toHaveLength(8);
  });
});

describe("residente del lote", () => {
  const LOT_SOLD_FREE = "20000000-0000-4000-8000-000000000004";
  const LOT_SOLD_ANDRES = "20000000-0000-4000-8000-000000000005";
  const hash = (n: number) => String(n).repeat(64);

  /**
   * P1: 4-12 vendido con María, 5-2 vendido con Andrés, 5-1 vendido sin
   * residente, 10-2 disponible con residente (no se muestra) y 4-2 disponible.
   * P2: su 4-12 vendido con Pedro.
   */
  async function withResidents() {
    const panel = await panelDb.fresh();
    await panel.sql.exec(`
      update lots set status = 'sold' where id = '${LOT_OTHER_PROJECT}';
      insert into lots (id, project_id, block_number, lot_number, area_m2, location, status) values
        ('${LOT_SOLD_FREE}', '${P1}', '5', '1', 90, 'middle', 'sold'),
        ('${LOT_SOLD_ANDRES}', '${P1}', '5', '2', 90, 'middle', 'sold');
      insert into residents (id, project_id, full_name, document_hash, document_last4, phone) values
        ('30000000-0000-4000-8000-000000000001', '${P1}', 'María Gómez', '${hash(1)}', '1111', '+573001111111'),
        ('30000000-0000-4000-8000-000000000002', '${P1}', 'Andres Ruiz', '${hash(2)}', '2222', null),
        ('30000000-0000-4000-8000-000000000003', '${P1}', 'Lucía Prado', '${hash(3)}', '3333', null),
        ('30000000-0000-4000-8000-000000000009', '${P2}', 'Pedro Otro', '${hash(9)}', '9999', null);
      insert into lot_residents (project_id, lot_id, resident_id, relation) values
        ('${P1}', '${LOT_1}', '30000000-0000-4000-8000-000000000001', 'owner'),
        ('${P1}', '${LOT_SOLD_ANDRES}', '30000000-0000-4000-8000-000000000002', 'owner'),
        ('${P1}', '20000000-0000-4000-8000-000000000002', '30000000-0000-4000-8000-000000000003', 'tenant'),
        ('${P2}', '${LOT_OTHER_PROJECT}', '30000000-0000-4000-8000-000000000009', 'owner');
    `);
    return panel;
  }

  const byLot = (rows: { blockNumber: string; lotNumber: string; residentName: string | null }[]) =>
    rows.map((r) => [`${r.blockNumber}-${r.lotNumber}`, r.residentName]);

  it("trae solo el nombre: vendido con residente, vendido sin residente y disponible", async () => {
    const { db } = await withResidents();
    const { rows, total } = await listLots(db, panelSession("consejo"), filters());
    expect(total).toBe(5);
    expect(byLot(rows)).toEqual([
      ["4-2", null],
      ["4-12", "María Gómez"],
      ["5-1", null],
      ["5-2", "Andres Ruiz"],
      // Disponible: aunque tenga residente, la celda va vacía.
      ["10-2", null],
    ]);
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(
      ["areaM2", "blockNumber", "id", "location", "lotNumber", "residentName", "status"].sort(),
    );
  });

  it("aísla por proyecto: cada sesión ve solo sus residentes", async () => {
    const { db } = await withResidents();
    const other = await listLots(db, panelSession("consejo", P2), filters());
    expect(byLot(other.rows)).toEqual([["4-12", "Pedro Otro"]]);
    expect((await listLots(db, panelSession("admin"), filters({ q: "pedro" }))).rows).toEqual([]);
    expect((await listLots(db, panelSession("admin", P2), filters({ q: "maría" }))).rows).toEqual([]);
  });

  it.each([
    [{ q: "maría" }, ["4-12"]],
    [{ q: "GÓMEZ" }, ["4-12"]],
    [{ q: "ruiz" }, ["5-2"]],
    // El residente de un lote disponible no se muestra ni se busca.
    [{ q: "lucía" }, []],
    [{ q: "a_" }, []],
    [{ q: "4-12" }, ["4-12"]],
  ])("busca por nombre con %j", async (query, expected) => {
    const { db } = await withResidents();
    const { rows } = await listLots(db, panelSession("admin"), filters(query));
    expect(rows.map((r) => `${r.blockNumber}-${r.lotNumber}`)).toEqual(expected);
  });

  it.each([
    ["resident", ["5-2", "4-12", "5-1", "4-2", "10-2"]],
    ["-resident", ["4-12", "5-2", "5-1", "4-2", "10-2"]],
  ])("ordena por residente (%s): sin asignar y disponibles al final", async (sort, expected) => {
    const { db } = await withResidents();
    const { rows } = await listLots(db, panelSession("admin"), filters({ sort }));
    expect(rows.map((r) => `${r.blockNumber}-${r.lotNumber}`)).toEqual(expected);
  });

  it("la exportación lleva el residente", async () => {
    const { db } = await withResidents();
    const rows = await exportLots(db, panelSession("contador"), filters({ sort: "resident" }));
    expect(byLot(rows)).toEqual([
      ["5-2", "Andres Ruiz"],
      ["4-12", "María Gómez"],
      ["5-1", null],
      ["4-2", null],
      ["10-2", null],
    ]);
  });
});

describe("permisos", () => {
  it.each(["superadmin", "admin"] as const)("%s crea, edita y exporta", async (role) => {
    const { db } = await panelDb.fresh();
    const session = panelSession(role);
    const id = await createLot(db, session, input);
    await updateLot(db, session, id, { ...input, status: "sold" });
    expect(await exportLots(db, session, filters())).toHaveLength(4);
  });

  it.each(["consejo", "contador"] as const)("%s no crea ni edita", async (role) => {
    const { db, audit } = await panelDb.fresh();
    const session = panelSession(role);
    await expect(createLot(db, session, input)).rejects.toThrow(ForbiddenError);
    await expect(updateLot(db, session, LOT_1, input)).rejects.toThrow(ForbiddenError);
    await expect(insertImportedLots(db, session, [input])).rejects.toThrow(ForbiddenError);
    expect(await audit()).toEqual([]);
  });

  it("el contador exporta solo su proyecto; el consejo no exporta", async () => {
    const { db } = await panelDb.fresh();
    expect(await exportLots(db, panelSession("contador"), filters())).toHaveLength(3);
    await expect(exportLots(db, panelSession("consejo"), filters())).rejects.toThrow(ForbiddenError);
  });
});

describe("cambios", () => {
  it("audita la edición con antes y después, y no registra si nada cambió", async () => {
    const { db, audit } = await panelDb.fresh();
    const session = panelSession("admin");
    const next = { ...input, blockNumber: "4", lotNumber: "12", areaM2: "130" };
    await updateLot(db, session, LOT_1, next);
    await updateLot(db, session, LOT_1, next);
    const log = await audit();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      project_id: P1,
      action: "lot.updated",
      entity_id: LOT_1,
      before: { areaM2: "120.50", status: "sold" },
      after: { areaM2: "130.00", status: "available" },
    });
  });

  it("rechaza duplicados y no deja rastro", async () => {
    const { db, audit } = await panelDb.fresh();
    const duplicate = { ...input, blockNumber: "4", lotNumber: "2" };
    await expect(createLot(db, panelSession("admin"), duplicate)).rejects.toThrow(/Ya existe/);
    await expect(updateLot(db, panelSession("admin"), LOT_1, duplicate)).rejects.toThrow(/Ya existe/);
    await expect(
      insertImportedLots(db, panelSession("admin"), [input, duplicate]),
    ).rejects.toThrow(/Vuelve a revisar/);
    expect(await audit()).toEqual([]);
    expect((await listLots(db, panelSession("admin"), filters())).total).toBe(3);
  });

  it("no edita un lote de otro proyecto aunque se conozca su id", async () => {
    const { sql, db } = await panelDb.fresh();
    await expect(updateLot(db, panelSession("admin"), LOT_OTHER_PROJECT, input)).rejects.toThrow(
      /no existe en este proyecto/,
    );
    const { rows } = await sql.query(`select 1 from lots where project_id = '${P2}' and area_m2 = 999`);
    expect(rows).toHaveLength(1);
  });
});
