import { beforeEach, describe, expect, it } from "vitest";

import { sharedPanelDb, LOT_1, LOT_OTHER_PROJECT, P1, P2, panelSession } from "@/test/panel";

import { searchFreeLots, searchResidents, SEARCH_LIMIT } from "./residents";
import { ForbiddenError } from "./session";

const panelDb = sharedPanelDb();

const LOT_10_2 = "20000000-0000-4000-8000-000000000002";
const LOT_4_2 = "20000000-0000-4000-8000-000000000003";
const hash = (n: number) => n.toString(16).padStart(64, "0");

let ctx: Awaited<ReturnType<typeof panelDb.fresh>>;
beforeEach(async () => {
  ctx = await panelDb.fresh();
});

/** María Gómez Ríos (2 lotes), dos homónimos «Juan Pérez», uno con % y _ en el nombre, y Pedro en P2. */
async function withResidents() {
  await ctx.sql.exec(`
    insert into residents (id, project_id, full_name, document_hash, document_last4, document_encrypted) values
      ('30000000-0000-4000-8000-000000000001', '${P1}', 'María Gómez Ríos', '${hash(1)}', '4050', 'v1.secreto'),
      ('30000000-0000-4000-8000-000000000002', '${P1}', 'Juan Pérez', '${hash(2)}', '1111', null),
      ('30000000-0000-4000-8000-000000000003', '${P1}', 'Juan Pérez', '${hash(3)}', '2222', null),
      ('30000000-0000-4000-8000-000000000004', '${P1}', 'Ana 100% del_lote', '${hash(4)}', '3333', null),
      ('30000000-0000-4000-8000-000000000009', '${P2}', 'Pedro Gómez', '${hash(9)}', '4050', null);
    update lots set status = 'sold' where id in ('${LOT_10_2}', '${LOT_4_2}', '${LOT_OTHER_PROJECT}');
    insert into lot_residents (project_id, lot_id, resident_id, relation) values
      ('${P1}', '${LOT_10_2}', '30000000-0000-4000-8000-000000000001', 'owner'),
      ('${P1}', '${LOT_4_2}', '30000000-0000-4000-8000-000000000001', 'tenant'),
      ('${P1}', '${LOT_1}', '30000000-0000-4000-8000-000000000002', 'owner'),
      ('${P2}', '${LOT_OTHER_PROJECT}', '30000000-0000-4000-8000-000000000009', 'owner');
  `);
}

const names = (page: Awaited<ReturnType<typeof searchResidents>>) => page.items.map((r) => r.fullName);

describe("searchResidents", () => {
  it.each([
    ["maria", ["María Gómez Ríos"]],
    ["GÓMEZ", ["María Gómez Ríos"]],
    // Las palabras en cualquier orden.
    ["rios maría", ["María Gómez Ríos"]],
    ["4050", ["María Gómez Ríos"]],
    ["50", ["María Gómez Ríos"]],
    ["1.020.304.050", ["María Gómez Ríos"]],
    ["9999", []],
    // % y _ se buscan tal cual, no como comodines.
    ["%", ["Ana 100% del_lote"]],
    // Con `_` como comodín, «z_r» encontraría «Gómez Ríos».
    ["z_r", []],
    ["del_", ["Ana 100% del_lote"]],
  ])("busca %j", async (query, expected) => {
    await withResidents();
    expect(names(await searchResidents(ctx.db, panelSession("admin"), query))).toEqual(expected);
  });

  it("muestra los últimos 4 dígitos y los lotes de cada uno para distinguir homónimos", async () => {
    await withResidents();
    const page = await searchResidents(ctx.db, panelSession("admin"), "juan perez");
    expect(page).toEqual({
      more: false,
      items: [
        { id: "30000000-0000-4000-8000-000000000002", fullName: "Juan Pérez", documentLast4: "1111", lots: ["4-12"] },
        { id: "30000000-0000-4000-8000-000000000003", fullName: "Juan Pérez", documentLast4: "2222", lots: [] },
      ],
    });
    expect((await searchResidents(ctx.db, panelSession("admin"), "maría")).items[0]?.lots).toEqual(["4-2", "10-2"]);
  });

  it("nunca devuelve la cédula, su hash ni el valor cifrado", async () => {
    await withResidents();
    const page = await searchResidents(ctx.db, panelSession("admin"), "");
    expect(Object.keys(page.items[0] ?? {}).sort()).toEqual(["documentLast4", "fullName", "id", "lots"]);
    expect(JSON.stringify(page)).not.toMatch(new RegExp(`${hash(1)}|secreto|document_hash`));
  });

  it("aísla por proyecto y no lista a los dados de baja", async () => {
    await withResidents();
    expect(names(await searchResidents(ctx.db, panelSession("admin"), "pedro"))).toEqual([]);
    expect(names(await searchResidents(ctx.db, panelSession("admin", P2), "4050"))).toEqual(["Pedro Gómez"]);
    await ctx.sql.exec(`update residents set deleted_at = now(), deleted_by = '90000000-0000-4000-8000-000000000001'
      where id = '30000000-0000-4000-8000-000000000003'`);
    expect(names(await searchResidents(ctx.db, panelSession("admin"), "juan"))).toEqual(["Juan Pérez"]);
  });

  it("valida la longitud y exige un rol de escritura", async () => {
    await expect(searchResidents(ctx.db, panelSession("admin"), "a".repeat(61))).rejects.toThrow(/demasiado larga/);
    for (const role of ["consejo", "contador"] as const) {
      await expect(searchResidents(ctx.db, panelSession(role), "")).rejects.toThrow(ForbiddenError);
      await expect(searchFreeLots(ctx.db, panelSession(role), "")).rejects.toThrow(ForbiddenError);
    }
  });
});

const lotKeys = (page: Awaited<ReturnType<typeof searchFreeLots>>) =>
  page.items.map((l) => `${l.blockNumber}-${l.lotNumber}`);

describe("searchFreeLots", () => {
  /** P1: 4-12 (vendido sin residente), 10-2 y 4-2; se agregan 4-1, 40-1 y 4-120. */
  async function withMoreLots() {
    await ctx.sql.exec(`
      insert into lots (id, project_id, block_number, lot_number, area_m2, location, status) values
        (uuid(), '${P1}', '4', '1', 90, 'middle', 'available'),
        (uuid(), '${P1}', '40', '1', 90, 'middle', 'available'),
        (uuid(), '${P1}', '4', '120', 90, 'middle', 'available');
    `);
  }

  it.each([
    ["4-12", ["4-12", "4-120"]],
    ["4 12", ["4-12", "4-120"]],
    ["mz 4 lote 12", ["4-12", "4-120"]],
    ["04-012", ["4-12", "4-120"]],
    ["4", ["4-1", "4-2", "4-12", "4-120", "40-1"]],
    ["", ["4-1", "4-2", "4-12", "4-120", "10-2", "40-1"]],
    ["%", []],
    ["4_", []],
    ["9-9", []],
  ])("busca %j en orden natural", async (query, expected) => {
    await withMoreLots();
    expect(lotKeys(await searchFreeLots(ctx.db, panelSession("admin"), query))).toEqual(expected);
  });

  it("solo los lotes que admite listFreeLots: sin residente y del proyecto de la sesión", async () => {
    await withResidents();
    // 10-2 y 4-2 son de María; 4-12 es de Juan.
    expect(lotKeys(await searchFreeLots(ctx.db, panelSession("admin"), ""))).toEqual([]);
    await ctx.sql.exec(`delete from lot_residents where lot_id = '${LOT_1}'`);
    expect(lotKeys(await searchFreeLots(ctx.db, panelSession("admin"), "4"))).toEqual(["4-12"]);
    expect(await searchFreeLots(ctx.db, panelSession("admin", P2), "4-12")).toEqual({ items: [], more: false });
  });

  it("valida la longitud", async () => {
    await expect(searchFreeLots(ctx.db, panelSession("admin"), "4".repeat(61))).rejects.toThrow(/demasiado larga/);
  });
});

describe("con 1700 lotes y 1700 residentes", () => {
  async function withVolume() {
    // Generados aquí (no en la semilla): 34 manzanas de 50 lotes, la mitad con su residente.
    const lotRows: string[] = [];
    const residentRows: string[] = [];
    const links: string[] = [];
    for (let i = 0; i < 1700; i++) {
      const lotId = `21000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      const residentId = `31000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
      const block = 100 + Math.floor(i / 50);
      lotRows.push(`('${lotId}', '${P1}', '${block}', '${(i % 50) + 1}', 100, 'middle', '${i % 2 ? "sold" : "available"}')`);
      residentRows.push(`('${residentId}', '${P1}', 'Residente ${i} Pérez', '${hash(1000 + i)}', '${String(i).padStart(4, "0").slice(-4)}')`);
      if (i % 2) links.push(`('${P1}', '${lotId}', '${residentId}', 'owner')`);
    }
    await ctx.sql.exec(`
      insert into lots (id, project_id, block_number, lot_number, area_m2, location, status) values ${lotRows.join(",")};
      insert into residents (id, project_id, full_name, document_hash, document_last4) values ${residentRows.join(",")};
      insert into lot_residents (project_id, lot_id, resident_id, relation) values ${links.join(",")};
    `);
  }

  it("devuelve como máximo 20, avisa si hay más y responde rápido", async () => {
    await withVolume();
    const session = panelSession("admin");
    const started = performance.now();
    const all = await searchResidents(ctx.db, session, "pérez");
    const lotsPage = await searchFreeLots(ctx.db, session, "");
    const elapsed = performance.now() - started;
    expect(all.items).toHaveLength(SEARCH_LIMIT);
    expect(all.more).toBe(true);
    expect(lotsPage).toMatchObject({ more: true });
    expect(lotsPage.items).toHaveLength(SEARCH_LIMIT);
    // Muy holgado: solo detecta un plan de consulta desastroso.
    expect(elapsed).toBeLessThan(2000);

    // Búsquedas precisas.
    expect(names(await searchResidents(ctx.db, session, "residente 1234"))).toEqual(["Residente 1234 Pérez"]);
    expect(names(await searchResidents(ctx.db, session, "1234"))).toEqual(["Residente 1234 Pérez"]);
    // La 124-34 (índice 1233) tiene residente: no se ofrece; la 124-35 (índice 1234) sí.
    expect(lotKeys(await searchFreeLots(ctx.db, session, "124-34"))).toEqual([]);
    expect(lotKeys(await searchFreeLots(ctx.db, session, "124-35"))).toEqual(["124-35"]);
    expect((await searchFreeLots(ctx.db, session, "124")).items.map((l) => l.blockNumber)).toEqual(
      Array(SEARCH_LIMIT).fill("124"),
    );
  });
});
