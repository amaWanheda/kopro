import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import { lotFiltersSchema, lotResidentSchema } from "@/lib/validation/lot";
import { updateResidentSchema } from "@/lib/validation/resident";
import {
  sharedPanelDb,
  LOT_1,
  LOT_OTHER_PROJECT,
  P1,
  P2,
  panelSession,
} from "@/test/panel";

import { lots } from "@/db/schema";

import {
  createLot,
  exportLots,
  getProjectTotals,
  insertImportedLots,
  listBlocks,
  listLots,
  previewLotUpdate,
  updateLot,
} from "./lots";
import { syncResidentLots, updateResident } from "./residents";
import { ForbiddenError } from "./session";
import { inTransaction } from "./transaction";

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
      ["areaM2", "blockNumber", "id", "location", "lotNumber", "residentId", "residentName", "status"].sort(),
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
    await updateLot(db, session, id, { ...input, areaM2: "91" });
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

const LOT_10_2 = "20000000-0000-4000-8000-000000000002";
const RESIDENT = "30000000-0000-4000-8000-000000000001";
const RESIDENT_P2 = "30000000-0000-4000-8000-000000000009";
/** 10 a. m. del 18/12/2026 en Bogotá. */
const NOW = new Date("2026-12-18T15:00:00.000Z");
/** LOT_1 (4-12, esquinero, 120,50 m², vendido) tal como lo devuelve el formulario. */
const lot1 = { blockNumber: "4", lotNumber: "12", areaM2: "120.50", location: "corner", status: "sold" } as const;

async function addResident(sql: { exec(statement: string): Promise<unknown> }, lotId = LOT_1, projectId = P1) {
  const residentId = projectId === P1 ? RESIDENT : RESIDENT_P2;
  await sql.exec(`
    insert into residents (id, project_id, full_name, document_hash, document_last4) values
      ('${residentId}', '${projectId}', 'María Gómez', '${"a".repeat(64)}', '1111');
    insert into lot_residents (project_id, lot_id, resident_id, relation) values
      ('${projectId}', '${lotId}', '${residentId}', 'owner');
  `);
}

const lotState = async (sql: { query<T>(s: string): Promise<{ rows: T[] }> }, lotId: string) =>
  (
    await sql.query<{ block_number: string; lot_number: string; status: string; area_m2: string }>(
      `select block_number, lot_number, status, cast(area_m2 as char) as area_m2 from lots where id = '${lotId}'`,
    )
  ).rows[0];

describe("estado con residente", () => {
  it("no pasa a disponible un lote vendido con residente: no guarda nada ni audita", async () => {
    const { db, sql, audit } = await panelDb.fresh();
    await addResident(sql);
    const attempt = updateLot(db, panelSession("admin"), LOT_1, { ...lot1, areaM2: "200", status: "available" });
    await expect(attempt).rejects.toThrow(
      "Este lote tiene un residente asignado. Quítalo en Residentes antes de dejarlo sin propietario.",
    );
    await expect(attempt).rejects.toMatchObject({ field: "status" });
    expect(await lotState(sql, LOT_1)).toMatchObject({ status: "sold", area_m2: "120.50" });
    expect(await audit()).toEqual([]);
    // La vista previa devuelve el mismo error.
    await expect(
      previewLotUpdate(db, panelSession("admin"), LOT_1, { ...lot1, status: "available" }, NOW),
    ).rejects.toMatchObject({ field: "status" });
  });

  it("sin residente sí pasa a disponible", async () => {
    const { db, sql } = await panelDb.fresh();
    await updateLot(db, panelSession("admin"), LOT_1, { ...lot1, status: "available" }, { now: NOW });
    expect(await lotState(sql, LOT_1)).toMatchObject({ status: "available" });
  });

  it("repara un lote incoherente: disponible con residente se edita y vuelve a vendido", async () => {
    const { db, sql, audit } = await panelDb.fresh();
    await addResident(sql, LOT_10_2);
    const tenTwo = { blockNumber: "10", lotNumber: "2", areaM2: "85", location: "middle", status: "available" } as const;
    await updateLot(db, panelSession("admin"), LOT_10_2, tenTwo, { now: NOW });
    await updateLot(db, panelSession("admin"), LOT_10_2, { ...tenTwo, status: "sold" }, { now: NOW });
    expect(await lotState(sql, LOT_10_2)).toMatchObject({ status: "sold", area_m2: "85.00" });
    expect((await audit()).map((a) => a.action)).toEqual(["lot.updated", "lot.updated"]);
  });

  it("aísla por proyecto: el residente de otro proyecto no bloquea, el propio sí", async () => {
    const { db, sql } = await panelDb.fresh();
    await sql.exec(`update lots set status = 'sold' where id = '${LOT_OTHER_PROJECT}'`);
    await addResident(sql, LOT_OTHER_PROJECT, P2);
    await updateLot(db, panelSession("admin"), LOT_1, { ...lot1, status: "available" }, { now: NOW });
    expect(await lotState(sql, LOT_1)).toMatchObject({ status: "available" });
    await expect(
      updateLot(db, panelSession("admin", P2), LOT_OTHER_PROJECT, {
        blockNumber: "4",
        lotNumber: "12",
        areaM2: "999",
        location: "corner",
        status: "available",
      }),
    ).rejects.toThrow(/residente asignado/);
    expect(await lotState(sql, LOT_OTHER_PROJECT)).toMatchObject({ status: "sold" });
  });

  it("asignar y pasar a disponible a la vez nunca deja un lote disponible con residente", async () => {
    for (let round = 0; round < 5; round++) {
      const { db, sql } = await panelDb.fresh();
      await sql.exec(`insert into residents (id, project_id, full_name, document_hash, document_last4) values
        ('${RESIDENT}', '${P1}', 'María Gómez', '${"a".repeat(64)}', '1111')`);
      const session = panelSession("admin");
      // El formulario se abrió con el lote disponible; mientras tanto, alguien se lo asigna a María.
      const assign = inTransaction(db, (tx) =>
        syncResidentLots(tx, session, RESIDENT, [{ lotId: LOT_10_2, relation: "owner" }], [], {
          today: "2026-12-18",
          currentFee: () => undefined,
        }),
      );
      const edit = updateLot(
        db,
        session,
        LOT_10_2,
        { blockNumber: "10", lotNumber: "2", areaM2: "81", location: "middle", status: "available" },
        { now: NOW },
      );
      const results = await Promise.allSettled([assign, edit]);
      expect(results[0].status).toBe("fulfilled");
      const [state] = await db.select({ status: lots.status }).from(lots).where(eq(lots.id, LOT_10_2));
      const { rows } = await sql.query(`select 1 from lot_residents where lot_id = '${LOT_10_2}'`);
      expect(rows).toHaveLength(1);
      expect(state?.status).toBe("sold");
    }
  });

  it("la importación no modifica un lote existente", async () => {
    const { db, sql, audit } = await panelDb.fresh();
    await addResident(sql);
    await expect(
      insertImportedLots(db, panelSession("admin"), [{ ...lot1, areaM2: "1", status: "available" }]),
    ).rejects.toThrow(/Vuelve a revisar/);
    expect(await lotState(sql, LOT_1)).toMatchObject({ status: "sold", area_m2: "120.50" });
    expect(await audit()).toEqual([]);
  });
});

describe("avisos de la edición", () => {
  const IDENTITY = "El residente tendrá que ingresar con la manzana y el lote nuevos. Las cuotas y los pagos se conservan.";
  const renumbered = { ...lot1, lotNumber: "13" };
  const preview = (db: Parameters<typeof previewLotUpdate>[0], input: Parameters<typeof previewLotUpdate>[3]) =>
    previewLotUpdate(db, panelSession("admin"), LOT_1, input, NOW);

  /** IBC de diciembre (16,6667 % → tasa 25,00 %; sin él, `ibc: false`) y la cuota de diciembre de LOT_1. */
  async function withDecemberFee(sql: { exec(statement: string): Promise<unknown> }, { ibc = true } = {}) {
    await sql.exec(`
      ${ibc ? "insert into ibc_rates (month, rate_pct, recorded_by) values ('2026-12-01', 16.6667, '90000000-0000-4000-8000-000000000001');" : ""}
      insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by, created_at) values
        (uuid(), '${P1}', '${LOT_1}', '2026-12-01', 'ordinary', 348000, 'Acta 12', '90000000-0000-4000-8000-000000000001', '2026-12-01 12:00:00');
    `);
  }

  it("sin residente ni movimientos no hay avisos", async () => {
    const { db } = await panelDb.fresh();
    expect(await preview(db, renumbered)).toEqual([]);
    expect(await preview(db, { ...lot1, status: "available" })).toEqual([]);
    expect(await preview(db, lot1)).toEqual([]);
  });

  it("cambiar el número con residente avisa que ingresará con los nuevos", async () => {
    const { db, sql } = await panelDb.fresh();
    await addResident(sql);
    expect(await preview(db, renumbered)).toEqual([{ kind: "identity", message: IDENTITY }]);
    expect(await preview(db, { ...lot1, blockNumber: "5" })).toEqual([{ kind: "identity", message: IDENTITY }]);
    // Cambiar solo el área no avisa.
    expect(await preview(db, { ...lot1, areaM2: "121" })).toEqual([]);
  });

  it("sin residente pero con movimientos (un ajuste) solo dice que se conservan", async () => {
    const { db, sql } = await panelDb.fresh();
    await sql.exec(`insert into adjustments (id, project_id, lot_id, amount, reason, created_by)
      values (uuid(), '${P1}', '${LOT_1}', 5000, 'Ajuste de prueba', '90000000-0000-4000-8000-000000000001')`);
    expect(await preview(db, renumbered)).toEqual([
      { kind: "identity", message: "Las cuotas y los pagos se conservan." },
    ]);
  });

  it("pasar a disponible con deuda muestra los importes", async () => {
    const { db, sql } = await panelDb.fresh();
    await withDecemberFee(sql);
    const warnings = await preview(db, { ...renumbered, status: "available" });
    expect(warnings).toEqual([
      { kind: "identity", message: "Las cuotas y los pagos se conservan." },
      {
        kind: "balance",
        balance: { ok: true, capital: 348_000, interest: 3_618, credit: 0 },
        message:
          "El lote queda sin propietario, con una deuda de $351.618 (capital $348.000, mora $3.618). El próximo residente asignado la recibirá.",
      },
    ]);
  });

  it("pasar a disponible con saldo a favor lo muestra", async () => {
    const { db, sql } = await panelDb.fresh();
    await sql.exec(`
      insert into adjustments (id, project_id, lot_id, amount, reason, created_by) values
        ('70000000-0000-4000-8000-000000000001', '${P1}', '${LOT_1}', -20000, 'Devolución', '90000000-0000-4000-8000-000000000001');
      insert into lot_credits (id, project_id, lot_id, adjustment_id, amount, refunded_capital, refunded_interest, credited_at) values
        (uuid(), '${P1}', '${LOT_1}', '70000000-0000-4000-8000-000000000001', 20000, 20000, 0, '2026-12-02 12:00:00');
    `);
    const warnings = await preview(db, { ...lot1, status: "available" });
    expect(warnings).toEqual([
      {
        kind: "balance",
        balance: { ok: true, capital: 0, interest: 0, credit: 20_000 },
        message: "El lote queda sin propietario, con un saldo a favor de $20.000. El próximo residente asignado lo recibirá.",
      },
    ]);
  });

  it("si falta un parámetro de mora avisa que no se pudo calcular, sin suponer cero", async () => {
    const { db, sql } = await panelDb.fresh();
    await withDecemberFee(sql, { ibc: false });
    const [warning] = await preview(db, { ...lot1, status: "available" });
    expect(warning).toMatchObject({
      kind: "balance",
      balance: { ok: false },
      message:
        "No se pudo calcular el saldo del lote porque falta un parámetro de mora. El próximo residente asignado recibirá el saldo que tenga.",
    });
  });

  it("guardar sin aceptar los avisos falla sin cambios; aceptándolos, guarda y audita", async () => {
    const { db, sql, audit } = await panelDb.fresh();
    await withDecemberFee(sql);
    const next = { ...renumbered, status: "available" } as const;
    const session = panelSession("admin");
    await expect(updateLot(db, session, LOT_1, next, { now: NOW })).rejects.toThrow(/Revisa los avisos/);
    await expect(updateLot(db, session, LOT_1, next, { now: NOW, accepted: ["identity"] })).rejects.toThrow(
      /Revisa los avisos/,
    );
    expect(await lotState(sql, LOT_1)).toMatchObject({ lot_number: "12", status: "sold" });
    expect(await audit()).toEqual([]);

    await updateLot(db, session, LOT_1, next, { now: NOW, accepted: ["identity", "balance"] });
    expect(await lotState(sql, LOT_1)).toMatchObject({ lot_number: "13", status: "available" });
    expect(await audit()).toEqual([
      expect.objectContaining({
        action: "lot.updated",
        before: expect.objectContaining({ lotNumber: "12", status: "sold" }),
        after: expect.objectContaining({ lotNumber: "13", status: "available" }),
      }),
    ]);
  });
});

describe("vendido siempre con residente", () => {
  const SECRET = "s".repeat(32);
  const REQUIRED = "Un lote con propietario debe tener un residente. Agrega el residente para continuar.";
  const tenTwo = { blockNumber: "10", lotNumber: "2", areaM2: "80", location: "middle", status: "available" } as const;
  const newResident = (over: object = {}) =>
    lotResidentSchema.parse({
      residentMode: "new",
      fullName: "Pedro Ruiz",
      cedula: "79000111",
      phone: "3001234567",
      email: "",
      consentDate: "2026-12-01",
      consentChannel: "paper",
      relation: "owner",
      ...over,
    });
  const existing = (residentId: string) =>
    lotResidentSchema.parse({ residentMode: "existing", residentId, relation: "tenant" });
  const holders = async (sql: { query<T>(s: string): Promise<{ rows: T[] }> }, lotId: string) =>
    (
      await sql.query<{ resident_id: string }>(`select resident_id from lot_residents where lot_id = '${lotId}'`)
    ).rows.map((r) => r.resident_id);
  const residentCount = async (sql: { query<T>(s: string): Promise<{ rows: T[] }> }) =>
    (await sql.query(`select 1 from residents`)).rows.length;

  it("rechaza pasar a vendido sin residente: no cambia nada ni audita", async () => {
    const { db, sql, audit } = await panelDb.fresh();
    const attempt = updateLot(db, panelSession("admin"), LOT_10_2, { ...tenTwo, areaM2: "81", status: "sold" }, { now: NOW });
    await expect(attempt).rejects.toThrow(REQUIRED);
    await expect(attempt).rejects.toMatchObject({ field: "residentMode" });
    expect(await lotState(sql, LOT_10_2)).toMatchObject({ status: "available", area_m2: "80.00" });
    await expect(createLot(db, panelSession("admin"), { ...input, status: "sold" })).rejects.toThrow(REQUIRED);
    expect((await listLots(db, panelSession("admin"), filters())).total).toBe(3);
    expect(await audit()).toEqual([]);
  });

  it("pasa a vendido con un residente existente, en una sola operación auditada", async () => {
    const { db, sql, audit } = await panelDb.fresh();
    await addResident(sql, LOT_4_2_ID);
    await updateLot(db, panelSession("admin"), LOT_10_2, { ...tenTwo, status: "sold" }, {
      now: NOW,
      resident: existing(RESIDENT),
    });
    expect(await lotState(sql, LOT_10_2)).toMatchObject({ status: "sold" });
    expect(await holders(sql, LOT_10_2)).toEqual([RESIDENT]);
    const log = await audit();
    expect(log.map((a) => a.action).sort()).toEqual(["lot.assigned", "lot.updated", "resident.updated"]);
    expect(log.find((a) => a.action === "resident.updated")).toMatchObject({
      before: { lots: ["4-2:owner"] },
      after: { lots: ["10-2:tenant", "4-2:owner"] },
    });
  });

  it("pasa a vendido creando un residente nuevo; la cédula no queda en la bitácora", async () => {
    const { db, sql, audit } = await panelDb.fresh();
    await updateLot(db, panelSession("admin"), LOT_10_2, { ...tenTwo, status: "sold" }, {
      now: NOW,
      resident: newResident(),
      secret: SECRET,
    });
    expect(await lotState(sql, LOT_10_2)).toMatchObject({ status: "sold" });
    expect(await holders(sql, LOT_10_2)).toHaveLength(1);
    const log = await audit();
    expect(log.map((a) => a.action).sort()).toEqual(["lot.assigned", "lot.updated", "resident.created"]);
    expect(JSON.stringify(log)).not.toMatch(/79000111|0111|3001234567/);
  });

  it("crea un lote vendido con su residente nuevo", async () => {
    const { db, sql } = await panelDb.fresh();
    const id = await createLot(db, panelSession("admin"), { ...input, status: "sold" }, {
      now: NOW,
      resident: newResident(),
      secret: SECRET,
    });
    expect(await lotState(sql, id)).toMatchObject({ status: "sold" });
    expect(await holders(sql, id)).toHaveLength(1);
  });

  it("si falla el alta del residente, el lote queda disponible y no se guarda nada", async () => {
    const { db, sql, audit } = await panelDb.fresh();
    await updateLot(db, panelSession("admin"), LOT_10_2, { ...tenTwo, status: "sold" }, {
      now: NOW,
      resident: newResident(),
      secret: SECRET,
    });
    const before = await audit();
    // Misma cédula en el proyecto: el alta falla.
    const attempt = updateLot(db, panelSession("admin"), LOT_4_2_ID, { ...lot4_2, status: "sold" }, {
      now: NOW,
      resident: newResident({ fullName: "Otro Nombre" }),
      secret: SECRET,
    });
    await expect(attempt).rejects.toThrow(/Ya hay un residente con esa cédula/);
    expect(await lotState(sql, LOT_4_2_ID)).toMatchObject({ status: "available" });
    expect(await holders(sql, LOT_4_2_ID)).toEqual([]);
    expect(await residentCount(sql)).toBe(1);
    expect(await audit()).toEqual(before);
  });

  it("rechaza un residente de otro proyecto sin cambiar nada", async () => {
    const { db, sql, audit } = await panelDb.fresh();
    await sql.exec(`update lots set status = 'sold' where id = '${LOT_OTHER_PROJECT}'`);
    await addResident(sql, LOT_OTHER_PROJECT, P2);
    await expect(
      updateLot(db, panelSession("admin"), LOT_10_2, { ...tenTwo, status: "sold" }, {
        now: NOW,
        resident: existing(RESIDENT_P2),
      }),
    ).rejects.toThrow("El residente elegido no existe en este proyecto.");
    expect(await lotState(sql, LOT_10_2)).toMatchObject({ status: "available" });
    expect(await holders(sql, LOT_10_2)).toEqual([]);
    expect(await audit()).toEqual([]);
  });

  it("si el lote ya tiene residente no pide otro", async () => {
    const { db, sql } = await panelDb.fresh();
    await addResident(sql);
    await updateLot(db, panelSession("admin"), LOT_1, { ...lot1, areaM2: "121" }, { now: NOW });
    expect(await lotState(sql, LOT_1)).toMatchObject({ status: "sold", area_m2: "121.00" });
  });

  it("un lote vendido sin residente (datos viejos) exige agregarlo al editarlo", async () => {
    const { db, sql } = await panelDb.fresh();
    await expect(
      updateLot(db, panelSession("admin"), LOT_1, { ...lot1, areaM2: "121" }, { now: NOW }),
    ).rejects.toThrow(REQUIRED);
    await updateLot(db, panelSession("admin"), LOT_1, lot1, { now: NOW, resident: newResident(), secret: SECRET });
    expect(await holders(sql, LOT_1)).toHaveLength(1);
    // En el listado se marca con "Falta residente": vendido y sin nombre.
    const { rows } = await listLots(db, panelSession("admin"), filters());
    expect(rows.find((r) => r.id === LOT_1)?.residentId).toBe((await holders(sql, LOT_1))[0]);
  });

  it("cambia un residente por otro en una sola operación: el lote sigue vendido", async () => {
    const { db, sql, audit } = await panelDb.fresh();
    await addResident(sql);
    await updateLot(db, panelSession("admin"), LOT_1, lot1, {
      now: NOW,
      resident: newResident(),
      secret: SECRET,
      expectedResidentId: RESIDENT,
    });
    const [holder] = await holders(sql, LOT_1);
    expect(holder).toBeDefined();
    expect(holder).not.toBe(RESIDENT);
    expect(await lotState(sql, LOT_1)).toMatchObject({ status: "sold" });
    expect((await audit()).find((a) => a.action === "lot.unassigned")).toMatchObject({
      entity_id: LOT_1,
      before: { status: "sold", residentId: RESIDENT },
      after: { status: "sold", residentId: null },
    });
  });

  it("no reemplaza si el residente del lote cambió mientras se editaba", async () => {
    const { db, sql, audit } = await panelDb.fresh();
    await addResident(sql);
    await expect(
      updateLot(db, panelSession("admin"), LOT_1, lot1, {
        now: NOW,
        resident: newResident(),
        secret: SECRET,
        expectedResidentId: null,
      }),
    ).rejects.toThrow(/cambió mientras editabas/);
    expect(await holders(sql, LOT_1)).toEqual([RESIDENT]);
    expect(await audit()).toEqual([]);
  });

  it("quitar el último residente y editar el lote a la vez nunca deja un vendido sin residente", async () => {
    for (let round = 0; round < 5; round++) {
      const { db, sql } = await panelDb.fresh();
      await addResident(sql, LOT_4_2_ID);
      await sql.exec(`update lots set status = 'sold' where id = '${LOT_4_2_ID}'`);
      await sql.exec(`insert into lot_residents (project_id, lot_id, resident_id, relation) values
        ('${P1}', '${LOT_10_2}', '${RESIDENT}', 'owner'); update lots set status = 'sold' where id = '${LOT_10_2}'`);
      const deps = { db, session: panelSession("admin"), secret: SECRET, now: NOW };
      // María deja la 4-2 mientras alguien edita el área de la 4-2 (con el formulario que aún la mostraba).
      const release = updateResident(
        deps,
        RESIDENT,
        updateResidentSchema.parse({
          fullName: "María Gómez",
          cedula: "",
          phone: "",
          email: "",
          consentDate: "2026-12-01",
          consentChannel: "paper",
          lots: [{ lotId: LOT_10_2, relation: "owner" }],
        }),
        undefined,
        ["release"],
      );
      const edit = updateLot(db, deps.session, LOT_4_2_ID, { ...lot4_2, areaM2: "101", status: "sold" }, { now: NOW });
      await Promise.allSettled([release, edit]);
      const [state] = await db.select({ status: lots.status }).from(lots).where(eq(lots.id, LOT_4_2_ID));
      const held = await holders(sql, LOT_4_2_ID);
      expect({ status: state?.status, holders: held.length }).not.toEqual({ status: "sold", holders: 0 });
    }
  });
});

const LOT_4_2_ID = "20000000-0000-4000-8000-000000000003";
const lot4_2 = { blockNumber: "4", lotNumber: "2", areaM2: "100.10", location: "middle", status: "available" } as const;

it("insertImportedLots nunca crea un lote vendido sin residente", async () => {
  const { db, sql } = await panelDb.fresh();
  await insertImportedLots(db, panelSession("admin"), [{ ...input, lotNumber: "9", status: "sold" }]);
  const { rows } = await sql.query<{ status: string }>(`select status from lots where block_number = '5' and lot_number = '9'`);
  expect(rows).toEqual([{ status: "available" }]);
});
