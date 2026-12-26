import { describe, expect, it } from "vitest";
import writeXlsxFile from "write-excel-file/node";

import { LOT_STATUS_LABELS } from "@/config/lots";
import { ACTOR, sharedPanelDb, P1, P2, panelSession } from "@/test/panel";

import { importLotFile, readTable, reviewLotFile, reviewRows } from "./lot-import";
import { ForbiddenError } from "./session";

const panelDb = sharedPanelDb();

const HEADER = ["Manzana", "Lote", "Área m²", "Ubicación", "Estado"];
const none = new Set<string>();
const csv = (text: string) => new TextEncoder().encode(text);
/** Revisa una sola fila y devuelve su mensaje de error. */
const errorOf = (...row: (string | number | null)[]) =>
  reviewRows([HEADER, row], none).errors[0]?.message;

describe("reviewRows", () => {
  it("acepta filas válidas y normaliza manzana, lote, área y textos", () => {
    const review = reviewRows(
      [
        HEADER,
        ["04", "b1", "120,5", "ESQUINERO", "vendido"],
        [null, null, null, null, null],
        [5, 7, 98.30000000000001, " Medianero ", "Disponible"],
      ],
      none,
    );
    expect(review).toEqual({
      total: 2,
      errors: [],
      // "Vendido" sin residente entra como disponible y se cuenta para el resumen.
      soldAsAvailable: 1,
      valid: [
        { blockNumber: "4", lotNumber: "B1", areaM2: "120.5", location: "corner", status: "available" },
        { blockNumber: "5", lotNumber: "7", areaM2: "98.3", location: "middle", status: "available" },
      ],
    });
  });

  it("acepta «Con propietario» y «Sin propietario», también tal como los exporta Kopro", () => {
    const review = reviewRows(
      [
        HEADER,
        ["1", "1", "100", "esquinero", "con propietario"],
        ["1", "2", "100", "esquinero", " SIN  PROPIETARIO "],
        ["1", "3", "100", "medianero", LOT_STATUS_LABELS.sold],
        ["1", "4", "100", "medianero", LOT_STATUS_LABELS.available],
      ],
      none,
    );
    expect(review.errors).toEqual([]);
    // Los «con propietario» entran sin propietario hasta que se les asigna residente.
    expect(review.soldAsAvailable).toBe(2);
    expect(review.valid.map((l) => l.status)).toEqual(["available", "available", "available", "available"]);
  });

  it("rechaza los duplicados del archivo y los que ya existen, con su fila", () => {
    const review = reviewRows(
      [
        HEADER,
        ["4", "1", "100", "esquinero", "disponible"],
        ["04", "01", "200", "medianero", "vendido"],
        ["4", "12", "100", "esquinero", "disponible"],
      ],
      new Set(["4-12"]),
    );
    expect(review.valid).toHaveLength(1);
    expect(review.errors).toEqual([
      { row: 3, message: "La manzana 4, lote 1 está repetida: ya aparece en la fila 2." },
      { row: 4, message: "La manzana 4, lote 12 ya existe en el proyecto." },
    ]);
  });

  it.each([
    ["ubicación inválida", ["4", "1", "100", "central", "disponible"], /ubicación/],
    ["ubicación vacía", ["4", "1", "100", "", "disponible"], /ubicación/],
    ["estado inválido", ["4", "1", "100", "esquinero", "reservado"], /estado/],
    ["área vacía", ["4", "1", "", "esquinero", "disponible"], /^Falta el área\.$/],
    ["área nula", ["4", "1", null, "esquinero", "disponible"], /^Falta el área\.$/],
    ["área negativa", ["4", "1", -5, "esquinero", "disponible"], /mayor que cero/],
    ["área negativa en texto", ["4", "1", "-5,5", "esquinero", "disponible"], /mayor que cero/],
    ["área cero", ["4", "1", "0,00", "esquinero", "disponible"], /mayor que cero/],
    ["área con separador de miles ambiguo", ["4", "1", "1.234", "esquinero", "disponible"], /miles/],
    ["área con más de 2 decimales", ["4", "1", 100.123, "esquinero", "disponible"], /2 decimales/],
    ["área que no es número", ["4", "1", "cien", "esquinero", "disponible"], /números/],
    ["manzana vacía", ["", "1", "100", "esquinero", "disponible"], /manzana/],
    ["lote cero", ["4", "0", "100", "esquinero", "disponible"], /lote/],
  ])("reporta %s", (_case, row, message) => {
    expect(errorOf(...row)).toMatch(message);
  });

  it("junta todos los errores de una fila", () => {
    expect(errorOf("4", "1", "", "central", "x")).toMatch(/área.*ubicación.*estado/);
  });

  it("exige las columnas y al menos una fila", () => {
    expect(() => reviewRows([["Manzana", "Lote"], ["4", "1"]], none)).toThrow(/área m², ubicación, estado/);
    expect(() => reviewRows([HEADER], none)).toThrow(/no tiene filas/);
    expect(() => reviewRows([], none)).toThrow(/vacío/);
    expect(() => reviewRows([[...HEADER, "Mz"], ["4"]], none)).toThrow(/repetida/);
  });
});

describe("readTable", () => {
  it.each([
    ["punto y coma", "﻿manzana;lote;área m²;ubicación;estado\r\n4;1;120,5;esquinero;vendido\r\n"],
    ["coma", 'manzana,lote,área m²,ubicación,estado\n4,1,"120,5",esquinero,vendido'],
    ["tabulador", "manzana\tlote\tárea m²\tubicación\testado\n4\t1\t120,5\tesquinero\tvendido\n"],
  ])("lee CSV separado por %s", async (_case, text) => {
    const review = reviewRows(await readTable(csv(text)), none);
    expect(review.errors).toEqual([]);
    expect(review.valid).toMatchObject([{ blockNumber: "4", lotNumber: "1", areaM2: "120.5" }]);
  });

  it("lee un CSV guardado por Excel en Windows-1252", async () => {
    const bytes = Buffer.from("manzana;lote;área;ubicación;estado\n4;1;10;esquinero;vendido", "latin1");
    expect(reviewRows(await readTable(bytes), none).valid).toHaveLength(1);
  });

  it("lee un .xlsx con números y textos", async () => {
    const bytes = await writeXlsxFile([
      HEADER.map((value) => ({ value })),
      [{ value: 4 }, { value: "1A" }, { value: 120.3 }, { value: "Medianero" }, { value: "Disponible" }],
    ]).toBuffer();
    expect(reviewRows(await readTable(bytes), none)).toMatchObject({
      errors: [],
      valid: [{ blockNumber: "4", lotNumber: "1A", areaM2: "120.3" }],
    });
  });

  it("rechaza archivos que no son de Excel ni CSV", async () => {
    await expect(readTable(new Uint8Array())).rejects.toThrow(/vacío/);
    await expect(readTable(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]))).rejects.toThrow(/\.xls/);
    await expect(readTable(new Uint8Array([0x50, 0x4b, 3, 4, 9]))).rejects.toThrow(/Excel/);
    await expect(readTable(new Uint8Array([1, 0, 2]))).rejects.toThrow(/CSV/);
    await expect(readTable(new Uint8Array(901 * 1024))).rejects.toThrow(/900 KB/);
  });
});

describe("importLotFile", () => {
  const file = csv(
    "manzana;lote;area;ubicacion;estado\n4;12;10;esquinero;vendido\n7;1;10,25;esquinero;vendido\n7;2;20;medianero;disponible",
  );

  it("importa solo en el proyecto de la sesión y audita cada lote", async () => {
    const { sql, db, audit } = await panelDb.fresh();
    const review = await reviewLotFile(db, panelSession("admin"), file);
    expect(review.errors).toHaveLength(1);
    expect(await importLotFile(db, panelSession("admin"), file, 2)).toEqual({ imported: 2, soldAsAvailable: 1 });

    const created = await sql.query<{ project_id: string }>(
      `select project_id from lots where block_number = '7'`,
    );
    expect(created.rows.map((r) => r.project_id)).toEqual([P1, P1]);
    const log = await audit();
    expect(log).toHaveLength(2);
    expect(log[0]).toMatchObject({ project_id: P1, action: "lot.created", actor_user_id: ACTOR });
    expect(log.map((l) => l.after?.areaM2).sort()).toEqual(["10.25", "20.00"]);
    // Ningún lote importado queda vendido sin residente.
    expect(log.map((l) => l.after?.status)).toEqual(["available", "available"]);
    const sold = await sql.query(`select 1 from lots where block_number = '7' and status = 'sold'`);
    expect(sold.rows).toEqual([]);

    // En el otro proyecto la 7-1 sigue libre: los duplicados se miran por proyecto.
    const other = await reviewLotFile(db, panelSession("admin", P2), file);
    expect(other.valid).toHaveLength(2);
  });

  it("no importa si el resultado cambió desde la vista previa, ni sin filas válidas", async () => {
    const { db, audit } = await panelDb.fresh();
    await expect(importLotFile(db, panelSession("admin"), file, 3)).rejects.toThrow(/cambió/);
    await importLotFile(db, panelSession("admin"), file, 2);
    await expect(importLotFile(db, panelSession("admin"), file, 0)).rejects.toThrow(/No hay filas/);
    expect(await audit()).toHaveLength(2);
  });

  it.each(["consejo", "contador"] as const)("%s no puede revisar ni importar", async (role) => {
    const { db } = await panelDb.fresh();
    await expect(reviewLotFile(db, panelSession(role), file)).rejects.toThrow(ForbiddenError);
    await expect(importLotFile(db, panelSession(role), file, 2)).rejects.toThrow(ForbiddenError);
  });
});
