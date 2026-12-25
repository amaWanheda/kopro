import { describe, expect, it, vi } from "vitest";
import writeXlsxFile from "write-excel-file/node";

import { sharedPanelDb, LOT_1, LOT_OTHER_PROJECT, P1, P2, panelSession } from "@/test/panel";

import {
  importResidentFile,
  reviewResidentFile,
  reviewResidentRows,
  residentTemplate,
  TEMPLATE_HEADERS,
  type ImportContext,
} from "./resident-import";
import { openResidentDocument } from "./crypto/pii";
import { createResident } from "./residents";
import { ForbiddenError } from "./session";
import { readTable } from "./table-file";

const panelDb = sharedPanelDb();

const SECRET = "s".repeat(32);
const LOT_10_2 = "20000000-0000-4000-8000-000000000002";
const LOT_4_2 = "20000000-0000-4000-8000-000000000003";
const HEADER = ["Nombre", "Cédula", "Teléfono", "Correo", "Manzana", "Lote"];
const csv = (text: string) => new TextEncoder().encode(text);

/** Contexto de P1 sin base: la 4-12 vendida sin residente, la 10-2 y la 4-2 libres, la 7-7 con residente. */
const context = (over: Partial<ImportContext> = {}): ImportContext => ({
  lots: new Map([
    ["4-12", { id: LOT_1, status: "sold", hasResident: false }],
    ["10-2", { id: LOT_10_2, status: "available", hasResident: false }],
    ["4-2", { id: LOT_4_2, status: "available", hasResident: false }],
    ["7-7", { id: "20000000-0000-4000-8000-000000000077", status: "sold", hasResident: true }],
  ]),
  hasDocument: () => false,
  ...over,
});
const errorsOf = (...rows: (string | number | null)[][]) =>
  reviewResidentRows([HEADER, ...rows], context()).errors;

describe("reviewResidentRows", () => {
  it("agrupa por cédula: varias filas son un residente con varios lotes", () => {
    const review = reviewResidentRows(
      [
        HEADER,
        ["María Gómez", "1.020.304.050", 3001234567, "maria@correo.co", "10", "02"],
        [null, null, null, null, null, null],
        ["María Gómez", 1020304050, "300 123 4567", "maria@correo.co", 4, 2],
      ],
      context(),
    );
    expect(review).toEqual({
      total: 2,
      errors: [],
      currentFee: null,
      currentFeeDefaulted: 0,
      residents: [
        {
          fullName: "María Gómez",
          cedula: "1020304050",
          phone: "+573001234567",
          email: "maria@correo.co",
          lots: [
            { lotId: LOT_10_2, blockNumber: "10", lotNumber: "2", row: 2 },
            { lotId: LOT_4_2, blockNumber: "4", lotNumber: "2", row: 4 },
          ],
        },
      ],
    });
  });

  it("teléfono y correo son opcionales, también sus columnas", () => {
    const review = reviewResidentRows(
      [["Lote", "Manzana", "Cédula", "Nombre completo"], ["2", "10", "79000111", "Pedro Ruiz"]],
      context(),
    );
    expect(review.residents).toMatchObject([{ fullName: "Pedro Ruiz", phone: null, email: null }]);
  });

  it("da el error de cada fila: faltan datos, no existe, ya asignado o repetido; un vendido sin residente sí se asigna", () => {
    expect(
      errorsOf(
        ["", "1020304050", "", "", "10", "2"],
        ["Ana Ruiz", "", "", "", "", "2"],
        ["Ana Ruiz", "1020304050", "", "", "99", "1"],
        ["Ana Ruiz", "1020304050", "", "", "7", "7"],
        ["Ana Ruiz", "1020304050", "", "", "4", "12"],
        ["Ana Ruiz", "1020304050", "", "", "4", "2"],
        ["Ana Ruiz", "1020304050", "", "", "04", "2"],
        ["Ana Ruiz", "1020304050", "123", "no-es-correo", "10", "2"],
      ),
    ).toEqual([
      { row: 2, message: "Escribe el nombre completo." },
      { row: 3, message: expect.stringMatching(/cédula.*Falta la manzana/) },
      { row: 4, message: "La manzana 99, lote 1 no existe en el proyecto." },
      { row: 5, message: "La manzana 7, lote 7 ya está asignado a otro residente." },
      { row: 8, message: "La manzana 4, lote 2 está repetido: ya aparece en la fila 7." },
      { row: 9, message: expect.stringMatching(/celular.*correo/i) },
    ]);
  });

  it("rechaza una cédula con datos distintos en el archivo o que ya existe en el proyecto", () => {
    expect(
      errorsOf(["María Gómez", "1020304050", "", "", "10", "2"], ["Maria Gomez", "1020304050", "", "", "4", "2"]),
    ).toEqual([{ row: 3, message: "Esa cédula ya aparece en la fila 2 con otro nombre, teléfono o correo." }]);
    const existing = reviewResidentRows(
      [HEADER, ["María Gómez", "1020304050", "", "", "10", "2"]],
      context({ hasDocument: (c) => c === "1020304050" }),
    );
    expect(existing.errors[0]?.message).toMatch(/Ya hay un residente con esa cédula/);
  });

  it("exige las columnas y al menos una fila", () => {
    expect(() => reviewResidentRows([["Nombre", "Manzana", "Lote"]], context())).toThrow(/cédula/);
    expect(() => reviewResidentRows([HEADER], context())).toThrow(/no tiene filas/);
  });
});

describe("plantilla", () => {
  it("se lee con la misma importación y no trae datos de ejemplo", async () => {
    const rows = await readTable(await residentTemplate());
    expect(rows).toEqual([TEMPLATE_HEADERS]);
    expect(() => reviewResidentRows(rows, context())).toThrow(/no tiene filas/);
  });
});

describe("importResidentFile", () => {
  const deps = async (role: Parameters<typeof panelSession>[0] = "admin", projectId = P1) => {
    const ctx = await panelDb.fresh();
    return { ctx, deps: { db: ctx.db, session: panelSession(role, projectId), secret: SECRET } };
  };
  const file = csv(
    "nombre;cedula;telefono;correo;manzana;lote\n" +
      "María Gómez;1020304050;3001234567;maria@correo.co;10;2\n" +
      "María Gómez;1020304050;3001234567;maria@correo.co;4;2\n" +
      "Pedro Ruiz;79000111;;;99;1\n",
  );
  const valid = csv(
    "nombre;cedula;telefono;correo;manzana;lote\n" +
      "María Gómez;1020304050;3001234567;maria@correo.co;10;2\n" +
      "María Gómez;1020304050;3001234567;maria@correo.co;4;2\n",
  );

  it("importa en una transacción: residentes, lotes vendidos y bitácora sin cédula ni teléfono", async () => {
    const { ctx, deps: d } = await deps();
    const review = await reviewResidentFile(d, valid);
    expect(review.errors).toEqual([]);
    expect(await importResidentFile(d, valid, { residents: 1, lots: 2 })).toEqual({ residents: 1, lots: 2 });

    const links = await ctx.sql.query<{ lot_id: string; status: string; project_id: string }>(
      `select lr.lot_id, l.status, lr.project_id from lot_residents lr join lots l on l.id = lr.lot_id order by lr.lot_id`,
    );
    expect(links.rows).toEqual([
      { lot_id: LOT_10_2, status: "sold", project_id: P1 },
      { lot_id: LOT_4_2, status: "sold", project_id: P1 },
    ]);
    const stored = await ctx.sql.query(`select data_consent_at, document_last4 from residents`);
    expect(stored.rows).toEqual([{ data_consent_at: null, document_last4: "4050" }]);

    const log = await ctx.audit();
    expect(log.map((l) => l.action).sort()).toEqual([
      "lot.assigned",
      "lot.assigned",
      "resident.created",
      "resident.imported",
    ]);
    expect(log.find((l) => l.action === "resident.imported")).toMatchObject({
      project_id: P1,
      after: { rows: 2, residents: 1, lots: 2 },
    });
    expect(log.find((l) => l.action === "lot.assigned")).toMatchObject({
      before: { status: "available", residentId: null },
      after: { status: "sold", relation: "owner" },
    });
    expect(JSON.stringify(log)).not.toMatch(/1020304050|4050|3001234567|maria@/);
  });

  it("guarda la cédula cifrada de cada residente importado", async () => {
    const key = Buffer.alloc(32, 4);
    vi.stubEnv("PII_ENCRYPTION_KEY", key.toString("base64"));
    try {
      const { ctx, deps: d } = await deps();
      await importResidentFile(d, valid, { residents: 1, lots: 2 });
      const stored = await ctx.sql.query<{ id: string; project_id: string; sealed: string }>(
        "select id, project_id, document_encrypted as sealed from residents",
      );
      const [resident] = stored.rows;
      expect(resident?.sealed).toMatch(/^v1\./);
      expect(resident?.sealed).not.toContain("1020304050");
      expect(
        openResidentDocument({ projectId: resident?.project_id ?? "", residentId: resident?.id ?? "" }, resident?.sealed ?? "", new Map([[1, key]])),
      ).toBe("1020304050");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("con cualquier error no importa nada", async () => {
    const { ctx, deps: d } = await deps();
    const review = await reviewResidentFile(d, file);
    expect(review.errors).toEqual([{ row: 4, message: "La manzana 99, lote 1 no existe en el proyecto." }]);
    await expect(importResidentFile(d, file, { residents: 1, lots: 2 })).rejects.toThrow(/errores/);
    expect((await ctx.sql.query(`select 1 from residents`)).rows).toHaveLength(0);
    expect(await ctx.audit()).toEqual([]);
  });

  it("asigna su residente a un lote vendido sin residente (datos viejos): queda corregido", async () => {
    const { ctx, deps: d } = await deps();
    const fix = csv("nombre;cedula;telefono;correo;manzana;lote\nPedro Ruiz;79000111;;;4;12\n");
    expect(await importResidentFile(d, fix, { residents: 1, lots: 1 })).toEqual({ residents: 1, lots: 1 });
    const { rows } = await ctx.sql.query(
      `select l.status from lots l join lot_residents lr on lr.lot_id = l.id where l.id = '${LOT_1}'`,
    );
    expect(rows).toEqual([{ status: "sold" }]);
  });

  it("no importa si el resultado cambió desde la vista previa", async () => {
    const { ctx, deps: d } = await deps();
    await expect(importResidentFile(d, valid, { residents: 1, lots: 1 })).rejects.toThrow(/cambió/);
    expect((await ctx.sql.query(`select 1 from residents`)).rows).toHaveLength(0);
  });

  it("si otro asignó un lote entre la revisión y el guardado, no importa nada", async () => {
    const { ctx, deps: d } = await deps();
    await reviewResidentFile(d, valid);
    // Alguien asigna la 4-2 desde el formulario mientras tanto.
    await createResident(
      { ...d, now: new Date("2026-12-16T15:00:00Z") },
      {
        fullName: "Pedro Ruiz",
        cedula: "79000111",
        phone: null,
        email: null,
        consentDate: "2026-12-01",
        consentChannel: "paper",
        lots: [{ lotId: LOT_4_2, relation: "owner" }],
      },
    );
    await expect(importResidentFile(d, valid, { residents: 1, lots: 2 })).rejects.toThrow(/errores/);
    const names = await ctx.sql.query(`select full_name from residents`);
    expect(names.rows).toEqual([{ full_name: "Pedro Ruiz" }]);
    expect(await ctx.sql.query(`select status from lots where id = '${LOT_10_2}'`)).toMatchObject({
      rows: [{ status: "available" }],
    });
  });

  it("lee .xlsx y busca los lotes solo en el proyecto de la sesión", async () => {
    const xlsx = await writeXlsxFile([
      HEADER.map((value) => ({ value })),
      [{ value: "Pedro Ruiz" }, { value: 79000111 }, null, null, { value: 4 }, { value: 12 }],
    ]).toBuffer();
    const { ctx, deps: d } = await deps("admin", P2);
    expect(await importResidentFile(d, new Uint8Array(xlsx), { residents: 1, lots: 1 })).toEqual({
      residents: 1,
      lots: 1,
    });
    const links = await ctx.sql.query(`select lot_id, project_id from lot_residents`);
    expect(links.rows).toEqual([{ lot_id: LOT_OTHER_PROJECT, project_id: P2 }]);
    // En P1 la 10-2 sigue libre.
    const p1 = await reviewResidentFile({ ...d, session: panelSession("admin", P1) }, valid);
    expect(p1.errors).toEqual([]);
  });

  it.each(["consejo", "contador"] as const)("%s no puede revisar ni importar", async (role) => {
    const { deps: d } = await deps(role);
    await expect(reviewResidentFile(d, valid)).rejects.toThrow(ForbiddenError);
    await expect(importResidentFile(d, valid, { residents: 1, lots: 2 })).rejects.toThrow(ForbiddenError);
  });
});
