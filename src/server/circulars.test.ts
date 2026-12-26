import { beforeEach, describe, expect, it } from "vitest";

import { circularDraftSchema, circularWithdrawSchema } from "@/lib/validation/circulars";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { ADMIN, handOverL1ToPedro, L2, L3, NOW, P1, P2, pedroSession, R1, residentSession, seedPaymentsFixture } from "@/test/payments-fixture";
import { SAMPLE_PDF } from "@/test/pdf";

import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import {
  countCircularRecipients,
  countUnreadCirculars,
  createCircularDraft,
  deleteCircularDraft,
  getResidentCircular,
  getStaffCircular,
  isProjectDraft,
  listProjectBlocks,
  listResidentCirculars,
  listStaffCirculars,
  markCircularRead,
  publishCircular,
  removeCircularPdf,
  residentCircularPdf,
  setCircularPdf,
  staffCircularPdf,
  updateCircularDraft,
  withdrawCircular,
} from "./circulars";
import { UserError } from "./errors";
import { ForbiddenError } from "./session";

const shared = sharedTestDb();

let sql: TestSql;
let db: Db;

const staff = (role: ProjectSession["role"] = "admin", over: Partial<ProjectSession> = {}): ProjectSession => ({
  authUserId: ADMIN,
  userName: "Ana",
  role,
  projectId: P1,
  projectName: "Proyecto A",
  ...over,
});

const rows = async <T = Record<string, unknown>>(statement: string) => (await sql.query<T>(statement)).rows;

const TITLE = "Corte de agua el sábado";
const BODY = "Señores residentes:\nEl sábado no habrá agua de 8 a 12.\n<b>Gracias</b>";
const REASON = "Tenía la fecha equivocada";
const FILE_NAME = "aviso-corte.pdf";

// Proyecto A: manzana 4 (L1 de Laura, L2 de Sofía) y manzana 5 (L5 de Mario, L6 sin residente).
// Proyecto B: manzana 4 (L3 de Marta) y manzana 7 (L7, sin residente).
const L2_RESIDENT = "30000000-0000-4000-8000-000000000005";
const P2_RESIDENT = "30000000-0000-4000-8000-000000000006";
const R5 = "30000000-0000-4000-8000-000000000007";
const L5 = "20000000-0000-4000-8000-000000000005";
const L6 = "20000000-0000-4000-8000-000000000006";
const L7 = "20000000-0000-4000-8000-000000000007";

const sofia = () =>
  residentSession({ residentId: L2_RESIDENT, lotId: L2, sessionId: "50000000-0000-4000-8000-000000000005", userName: "Sofía", lotLabel: "Manzana 4 · Lote 13" });
const mario = () => residentSession({ residentId: R5, lotId: L5, sessionId: "50000000-0000-4000-8000-000000000007", userName: "Mario", lotLabel: "Manzana 5 · Lote 1" });
const marta = () =>
  residentSession({ residentId: P2_RESIDENT, lotId: L3, projectId: P2, projectName: "Proyecto B", sessionId: "50000000-0000-4000-8000-000000000006", userName: "Marta" });

const draft = (over: Partial<Parameters<typeof circularDraftSchema.parse>[0]> = {}) =>
  circularDraftSchema.parse({ title: TITLE, body: BODY, audience: "project", blocks: [], important: false, ...over });

/** Crea y publica; devuelve el id y el número. */
async function published(over: Parameters<typeof draft>[0] = {}, session = staff()) {
  const { id } = await createCircularDraft(db, session, draft(over), NOW);
  const { number } = await publishCircular(db, session, id, NOW);
  return { id, number };
}

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  await sql.exec(`
    insert into lots (id, project_id, block_number, lot_number, area_m2, location, status) values
      ('${L5}', '${P1}', '5', '1', 100, 'middle', 'sold'), ('${L6}', '${P1}', '5', '2', 100, 'middle', 'available'),
      ('${L7}', '${P2}', '7', '1', 100, 'middle', 'available');
    insert into residents (id, project_id, full_name, document_hash, document_last4) values
      ('${L2_RESIDENT}', '${P1}', 'Sofía Mora', '${"d".repeat(64)}', '1212'),
      ('${R5}', '${P1}', 'Mario Peña', '${"f".repeat(64)}', '5656'),
      ('${P2_RESIDENT}', '${P2}', 'Marta Díaz', '${"e".repeat(64)}', '3434');
    insert into lot_residents (project_id, lot_id, resident_id, relation) values
      ('${P1}', '${L2}', '${L2_RESIDENT}', 'owner'), ('${P1}', '${L5}', '${R5}', 'owner'), ('${P2}', '${L3}', '${P2_RESIDENT}', 'owner');
  `);
});

describe("validación (Zod)", () => {
  it("título de una línea, máximo 120; texto máximo 10.000; saltos de línea normalizados", () => {
    expect(draft({ title: "  Hola  ", body: "a\r\nb" })).toMatchObject({ title: "Hola", body: "a\nb" });
    expect(() => draft({ title: "x".repeat(121) })).toThrow("Máximo 120");
    expect(() => draft({ title: "dos\nlíneas" })).toThrow("una sola línea");
    expect(() => draft({ body: "x".repeat(10_001) })).toThrow("Máximo 10.000");
    expect(() => draft({ body: "   " })).toThrow("Escribe el texto");
    expect(draft({ body: "x".repeat(10_000) }).body).toHaveLength(10_000);
  });

  it("manzanas: al menos una si no va a todo el proyecto; en mayúsculas, sin repetir; ignoradas con todo el proyecto", () => {
    expect(() => draft({ audience: "blocks", blocks: [] })).toThrow("al menos una manzana");
    expect(draft({ audience: "blocks", blocks: ["b", "5", "B", "4"] }).blocks).toEqual(["4", "5", "B"]);
    expect(draft({ audience: "project", blocks: ["4"] }).blocks).toEqual([]);
    expect(() => draft({ audience: "blocks", blocks: ["04"] })).toThrow("Manzana inválida");
    expect(() => draft({ audience: "blocks", blocks: ["4; drop"] })).toThrow("Manzana inválida");
  });

  it("retirar exige motivo", () => {
    expect(() => circularWithdrawSchema.parse({ reason: "  " })).toThrow("motivo");
    expect(() => circularWithdrawSchema.parse({})).toThrow();
    expect(() => circularWithdrawSchema.parse({ reason: "x".repeat(501) })).toThrow("Máximo 500");
  });
});

describe("estados", () => {
  it("borrador → publicada (número y fecha) → retirada (motivo); sin vuelta atrás", async () => {
    const { id } = await createCircularDraft(db, staff(), draft(), NOW);
    expect(await rows(`select status, number, published_at, withdrawal_reason from circulars`)).toEqual([
      { status: "draft", number: null, published_at: null, withdrawal_reason: null },
    ]);
    await updateCircularDraft(db, staff(), id, draft({ title: "Corte de agua (corregido)", important: true }), NOW);
    await setCircularPdf(db, staff(), id, { fileName: FILE_NAME, pdf: SAMPLE_PDF }, NOW);
    await setCircularPdf(db, staff(), id, { fileName: "otro.pdf", pdf: SAMPLE_PDF }, NOW);
    expect(await rows(`select file_name from circular_attachments`)).toEqual([{ file_name: "otro.pdf" }]);

    expect(await publishCircular(db, staff(), id, NOW)).toEqual({ number: 1 });
    expect(await rows(`select status, number, important, published_by from circulars`)).toEqual([
      { status: "published", number: 1, important: 1, published_by: ADMIN },
    ]);

    // Publicada: no se edita, no se borra, no cambia el PDF, no se publica otra vez.
    await expect(updateCircularDraft(db, staff(), id, draft(), NOW)).rejects.toThrow("ya se publicó");
    await expect(deleteCircularDraft(db, staff(), id)).rejects.toThrow("ya se publicó");
    await expect(setCircularPdf(db, staff(), id, { fileName: FILE_NAME, pdf: SAMPLE_PDF }, NOW)).rejects.toThrow("ya se publicó");
    await expect(removeCircularPdf(db, staff(), id)).rejects.toThrow("ya se publicó");
    await expect(publishCircular(db, staff(), id, NOW)).rejects.toThrow("ya está publicada");
    expect(await isProjectDraft(db, staff(), id)).toBe(false);

    // Retirar exige motivo.
    await expect(withdrawCircular(db, staff(), id, "  ", NOW)).rejects.toThrow("motivo");
    await withdrawCircular(db, staff(), id, REASON, NOW);
    expect(await rows(`select status, number, withdrawal_reason from circulars`)).toEqual([{ status: "withdrawn", number: 1, withdrawal_reason: REASON }]);

    // Retirada: no se retira otra vez ni se vuelve a publicar.
    await expect(withdrawCircular(db, staff(), id, REASON, NOW)).rejects.toThrow("ya fue retirada");
    await expect(publishCircular(db, staff(), id, NOW)).rejects.toThrow("no se vuelve a publicar");
    await expect(updateCircularDraft(db, staff(), id, draft(), NOW)).rejects.toThrow("ya se publicó");

    // Publicar dos veces la misma no gastó número: la siguiente es la 2.
    expect((await published()).number).toBe(2);
  });

  it("un borrador no se retira: se borra, con sus manzanas y su PDF", async () => {
    const { id } = await createCircularDraft(db, staff(), draft({ audience: "blocks", blocks: ["4", "5"] }), NOW);
    await setCircularPdf(db, staff(), id, { fileName: FILE_NAME, pdf: SAMPLE_PDF }, NOW);
    await expect(withdrawCircular(db, staff(), id, REASON, NOW)).rejects.toThrow("bórralo");
    await deleteCircularDraft(db, staff(), id);
    expect(await rows(`select id from circulars`)).toEqual([]);
    expect(await rows(`select circular_id from circular_blocks`)).toEqual([]);
    expect(await rows(`select id from circular_attachments`)).toEqual([]);
    await expect(deleteCircularDraft(db, staff(), id)).rejects.toThrow("no existe");
  });

  it("quitar el PDF de un borrador; un archivo que no es PDF no se guarda", async () => {
    const { id } = await createCircularDraft(db, staff(), draft(), NOW);
    await expect(setCircularPdf(db, staff(), id, { fileName: FILE_NAME, pdf: Buffer.from("<html></html>") }, NOW)).rejects.toThrow("no es un PDF");
    await setCircularPdf(db, staff(), id, { fileName: FILE_NAME, pdf: SAMPLE_PDF }, NOW);
    await removeCircularPdf(db, staff(), id);
    expect(await rows(`select id from circular_attachments`)).toEqual([]);
  });
});

describe("en la base (triggers y checks)", () => {
  it("publicada: solo pasa a retirada, una vez; no se borra; sus manzanas y su PDF no cambian", async () => {
    const { id: draftId } = await createCircularDraft(db, staff(), draft({ audience: "blocks", blocks: ["4"] }), NOW);
    await setCircularPdf(db, staff(), draftId, { fileName: FILE_NAME, pdf: SAMPLE_PDF }, NOW);
    await publishCircular(db, staff(), draftId, NOW);

    await expect(sql.exec(`update circulars set title = 'otro'`)).rejects.toThrow("solo puede pasar a retirada");
    await expect(sql.exec(`update circulars set body = 'otro'`)).rejects.toThrow("solo puede pasar a retirada");
    await expect(sql.exec(`update circulars set important = 1`)).rejects.toThrow("solo puede pasar a retirada");
    await expect(sql.exec(`update circulars set status = 'draft', number = null, published_at = null, published_by = null`)).rejects.toThrow(
      "solo puede pasar a retirada",
    );
    await expect(sql.exec(`update circulars set number = 9`)).rejects.toThrow("solo puede pasar a retirada");
    await expect(sql.exec(`delete from circulars`)).rejects.toThrow("solo se borran los borradores");
    await expect(sql.exec(`insert into circular_blocks (project_id, circular_id, block_number) values ('${P1}', '${draftId}', '5')`)).rejects.toThrow(
      "solo cambian en un borrador",
    );
    await expect(sql.exec(`delete from circular_blocks`)).rejects.toThrow("solo cambian en un borrador");
    await expect(sql.exec(`update circular_blocks set block_number = '5'`)).rejects.toThrow("no se editan");
    await expect(sql.exec(`delete from circular_attachments`)).rejects.toThrow("solo cambia en un borrador");
    await expect(sql.exec(`update circular_attachments set file_name = 'x.pdf'`)).rejects.toThrow("no se edita");

    // Retirada sin motivo: el check lo impide.
    await expect(sql.exec(`update circulars set status = 'withdrawn', withdrawn_at = now(), withdrawn_by = '${ADMIN}'`)).rejects.toThrow();
    await withdrawCircular(db, staff(), draftId, REASON, NOW);
    await expect(sql.exec(`update circulars set withdrawal_reason = 'otro'`)).rejects.toThrow("retirada no cambia");
    await expect(sql.exec(`update circulars set status = 'published', withdrawn_at = null, withdrawn_by = null, withdrawal_reason = null`)).rejects.toThrow(
      "retirada no cambia",
    );
  });

  it("checks: número y fecha solo si se publicó; motivo solo si se retiró; un borrador no pasa a retirada", async () => {
    const { id } = await createCircularDraft(db, staff(), draft(), NOW);
    await expect(sql.exec(`update circulars set number = 1`)).rejects.toThrow();
    await expect(sql.exec(`update circulars set published_at = now()`)).rejects.toThrow();
    await expect(sql.exec(`update circulars set withdrawal_reason = 'x'`)).rejects.toThrow();
    await expect(sql.exec(`update circulars set status = 'published'`)).rejects.toThrow();
    await expect(
      sql.exec(`update circulars set status = 'withdrawn', number = 1, published_at = now(), published_by = '${ADMIN}',
                withdrawn_at = now(), withdrawn_by = '${ADMIN}', withdrawal_reason = 'x'`),
    ).rejects.toThrow("borrador no se retira");
    await expect(sql.exec(`update circulars set title = '   '`)).rejects.toThrow();
    await expect(sql.query(`update circulars set body = ?`, ["x".repeat(10_001)])).rejects.toThrow();
    // Un PDF con ruta o con caracteres de control en el nombre, o demasiado grande.
    await expect(
      sql.query(`insert into circular_attachments (id, project_id, circular_id, file_name, pdf) values (uuid(), ?, ?, ?, ?)`, [P1, id, "../a.pdf", SAMPLE_PDF]),
    ).rejects.toThrow();
    await expect(
      sql.query(`insert into circular_attachments (id, project_id, circular_id, file_name, pdf) values (uuid(), ?, ?, ?, ?)`, [P1, id, "a\\b.pdf", SAMPLE_PDF]),
    ).rejects.toThrow();
    await expect(
      sql.query(`insert into circular_attachments (id, project_id, circular_id, file_name, pdf) values (uuid(), ?, ?, ?, ?)`, [P1, id, "a\nb.pdf", SAMPLE_PDF]),
    ).rejects.toThrow();
    await expect(
      sql.query(`insert into circular_attachments (id, project_id, circular_id, file_name, pdf) values (uuid(), ?, ?, ?, ?)`, [
        P1,
        id,
        "a.pdf",
        Buffer.alloc(4 * 1024 * 1024 + 1, 0x25),
      ]),
    ).rejects.toThrow();
    // Llaves compuestas: una manzana o un PDF no cuelgan de una circular de otro proyecto.
    await expect(sql.exec(`insert into circular_blocks (project_id, circular_id, block_number) values ('${P2}', '${id}', '4')`)).rejects.toThrow();
    // Una lectura solo de una publicada.
    await expect(sql.exec(`insert into circular_reads (project_id, circular_id, resident_id) values ('${P1}', '${id}', '${R1}')`)).rejects.toThrow(
      "solo se leen circulares publicadas",
    );
  });

  it("las lecturas no se editan ni se borran", async () => {
    const { id } = await published();
    await markCircularRead(db, residentSession(), id, NOW);
    await expect(sql.exec(`update circular_reads set read_at = now()`)).rejects.toThrow("no se editan");
    await expect(sql.exec(`delete from circular_reads`)).rejects.toThrow("no se borran");
  });
});

describe("destinatarios", () => {
  it("todo el proyecto o varias manzanas; a cuántos lotes con residente llega", async () => {
    expect(await listProjectBlocks(db, staff())).toEqual(["4", "5"]);
    const all = await createCircularDraft(db, staff(), draft(), NOW);
    const some = await createCircularDraft(db, staff(), draft({ audience: "blocks", blocks: ["5", "4"] }), NOW);
    const five = await createCircularDraft(db, staff(), draft({ audience: "blocks", blocks: ["5"] }), NOW);
    // L1, L2 y L5 tienen residente; L6 no.
    expect(await countCircularRecipients(db, staff(), all.id)).toBe(3);
    expect(await countCircularRecipients(db, staff(), some.id)).toBe(3);
    expect(await countCircularRecipients(db, staff(), five.id)).toBe(1);
    expect((await getStaffCircular(db, staff(), some.id))?.blocks).toEqual(["4", "5"]);
  });

  it("una manzana inexistente o de otro proyecto no se guarda ni se publica", async () => {
    await expect(createCircularDraft(db, staff(), draft({ audience: "blocks", blocks: ["9"] }), NOW)).rejects.toThrow("La manzana 9 no existe");
    // La 7 solo existe en el proyecto B.
    await expect(createCircularDraft(db, staff(), draft({ audience: "blocks", blocks: ["4", "7", "9"] }), NOW)).rejects.toThrow(
      "Las manzanas 7, 9 no existen",
    );
    const { id } = await createCircularDraft(db, staff(), draft(), NOW);
    await expect(updateCircularDraft(db, staff(), id, draft({ audience: "blocks", blocks: ["7"] }), NOW)).rejects.toThrow("La manzana 7 no existe");
    expect(await rows(`select count(*) as n from circular_blocks`)).toEqual([{ n: 0 }]);

    // Una manzana que existía al guardar y ya no existe al publicar.
    await sql.exec(`insert into lots (id, project_id, block_number, lot_number, area_m2, location) values (uuid(), '${P1}', '8', '1', 90, 'middle')`);
    const eight = await createCircularDraft(db, staff(), draft({ audience: "blocks", blocks: ["8"] }), NOW);
    await sql.exec(`delete from lots where block_number = '8'`);
    await expect(publishCircular(db, staff(), eight.id, NOW)).rejects.toThrow("La manzana 8 no existe");
    expect(await rows(`select status from circulars where id = '${eight.id}'`)).toEqual([{ status: "draft" }]);
  });

  it("sin manzanas no se publica (aunque la base lo permita en un borrador)", async () => {
    const { id } = await createCircularDraft(db, staff(), draft({ audience: "blocks", blocks: ["4"] }), NOW);
    await sql.exec(`delete from circular_blocks`);
    await expect(publishCircular(db, staff(), id, NOW)).rejects.toThrow("al menos una manzana");
  });
});

describe("lo que ve el residente", () => {
  it("publicadas para todo el proyecto y para su manzana; nunca borradores, retiradas, otra manzana ni otro proyecto", async () => {
    await published({ title: "Para todos" });
    const forFour = await published({ title: "Manzana 4", audience: "blocks", blocks: ["4"] });
    const forFive = await published({ title: "Manzana 5", audience: "blocks", blocks: ["5"] });
    const withdrawn = await published({ title: "Retirada" });
    await withdrawCircular(db, staff(), withdrawn.id, REASON, NOW);
    const { id: draftId } = await createCircularDraft(db, staff(), draft({ title: "Borrador" }), NOW);
    const other = await published({ title: "Del proyecto B" }, staff("admin", { projectId: P2 }));
    const withPdf = await createCircularDraft(db, staff(), draft({ title: "Con PDF", audience: "blocks", blocks: ["5"] }), NOW);
    await setCircularPdf(db, staff(), withPdf.id, { fileName: FILE_NAME, pdf: SAMPLE_PDF }, NOW);
    const draftWithPdf = await createCircularDraft(db, staff(), draft({ title: "Borrador con PDF" }), NOW);
    await setCircularPdf(db, staff(), draftWithPdf.id, { fileName: FILE_NAME, pdf: SAMPLE_PDF }, NOW);
    await publishCircular(db, staff(), withPdf.id, NOW);

    const titles = async (session: ReturnType<typeof residentSession>) => (await listResidentCirculars(db, session)).map((c) => c.title).sort();
    expect(await titles(residentSession())).toEqual(["Manzana 4", "Para todos"]);
    expect(await titles(mario())).toEqual(["Con PDF", "Manzana 5", "Para todos"]);
    expect(await titles(marta())).toEqual(["Del proyecto B"]);

    for (const id of [forFive.id, withdrawn.id, draftId, other.id, withPdf.id, draftWithPdf.id]) {
      expect(await getResidentCircular(db, residentSession(), id)).toBeNull();
      expect(await residentCircularPdf(db, residentSession(), id)).toBeNull();
      await expect(markCircularRead(db, residentSession(), id, NOW)).rejects.toThrow("no existe");
    }
    expect(await getResidentCircular(db, residentSession(), "no-es-un-uuid")).toBeNull();
    expect((await residentCircularPdf(db, mario(), withPdf.id))?.fileName).toBe(FILE_NAME);
    expect(await getResidentCircular(db, residentSession(), forFour.id)).toMatchObject({ title: "Manzana 4", body: BODY, read: false, attachment: null });
  });

  it("la retirada deja de verse; también la ve quien llegó después de publicarse", async () => {
    const { id } = await published();
    expect(await listResidentCirculars(db, residentSession())).toHaveLength(1);
    // Pedro recibe L1 después de la publicación: la ve. Laura, que dejó el lote, ya no.
    await handOverL1ToPedro(sql);
    expect((await listResidentCirculars(db, pedroSession())).map((c) => c.id)).toEqual([id]);
    expect(await listResidentCirculars(db, residentSession())).toEqual([]);
    expect(await getResidentCircular(db, residentSession(), id)).toBeNull();
    await withdrawCircular(db, staff(), id, REASON, NOW);
    expect(await listResidentCirculars(db, pedroSession())).toEqual([]);
    expect(await getResidentCircular(db, pedroSession(), id)).toBeNull();
    // En el panel sigue, con su motivo.
    expect(await getStaffCircular(db, staff(), id)).toMatchObject({ status: "withdrawn", withdrawalReason: REASON });
  });

  it("ordenadas de la más reciente a la más antigua; las importantes no saltan arriba", async () => {
    const first = await createCircularDraft(db, staff(), draft({ title: "Primera", important: true }), NOW);
    await publishCircular(db, staff(), first.id, new Date("2026-12-10T15:00:00Z"));
    const second = await createCircularDraft(db, staff(), draft({ title: "Segunda" }), NOW);
    await publishCircular(db, staff(), second.id, new Date("2026-12-12T15:00:00Z"));
    const list = await listResidentCirculars(db, residentSession());
    expect(list.map((c) => [c.title, c.important, c.number])).toEqual([
      ["Segunda", false, 2],
      ["Primera", true, 1],
    ]);
  });

  it("el texto llega tal cual (texto plano): el HTML no se interpreta en el servidor", async () => {
    const { id } = await published();
    expect((await getResidentCircular(db, residentSession(), id))?.body).toBe(BODY);
  });
});

describe("lecturas", () => {
  it("una sola por residente; abrir la lista no cuenta; sin leer en el inicio", async () => {
    const a = await published();
    const b = await published();
    expect(await countUnreadCirculars(db, residentSession())).toBe(2);
    await listResidentCirculars(db, residentSession());
    await getResidentCircular(db, residentSession(), a.id);
    expect(await rows(`select count(*) as n from circular_reads`)).toEqual([{ n: 0 }]);

    expect(await markCircularRead(db, residentSession(), a.id, NOW)).toBe(true);
    expect(await markCircularRead(db, residentSession(), a.id, new Date(NOW.getTime() + 60_000))).toBe(false);
    const [first, second] = await Promise.all([markCircularRead(db, residentSession(), b.id, NOW), markCircularRead(db, residentSession(), b.id, NOW)]);
    expect([first, second].sort()).toEqual([false, true]);
    expect(await rows(`select count(*) as n from circular_reads`)).toEqual([{ n: 2 }]);
    expect(await countUnreadCirculars(db, residentSession())).toBe(0);
    expect((await listResidentCirculars(db, residentSession())).every((c) => c.read)).toBe(true);
    // Otro residente aún no la ha leído.
    expect(await countUnreadCirculars(db, sofia())).toBe(2);
  });

  it("por lote: cuenta si la abrió alguno de sus residentes actuales; quien dejó el lote o se dio de baja no cuenta", async () => {
    const { id } = await published();
    const summary = async () => (await listStaffCirculars(db, staff(), { status: undefined, page: 1 })).rows[0]?.reads;
    expect(await summary()).toEqual({ read: 0, total: 3 });

    await markCircularRead(db, residentSession(), id, NOW);
    expect(await summary()).toEqual({ read: 1, total: 3 });

    // Laura deja L1: su lectura ya no cuenta para el lote.
    await handOverL1ToPedro(sql);
    expect(await summary()).toEqual({ read: 0, total: 3 });
    await expect(markCircularRead(db, residentSession(), id, NOW)).rejects.toThrow("no existe");

    // Pedro (el residente actual) la abre: el lote cuenta una sola vez, aunque haya dos lecturas en su historia.
    await markCircularRead(db, pedroSession(), id, NOW);
    expect(await rows(`select count(*) as n from circular_reads`)).toEqual([{ n: 2 }]);
    expect(await summary()).toEqual({ read: 1, total: 3 });

    await markCircularRead(db, sofia(), id, NOW);
    expect(await summary()).toEqual({ read: 2, total: 3 });
    const detail = await getStaffCircular(db, staff(), id);
    expect(detail?.lotReads?.map((l) => [l.blockNumber, l.lotNumber, l.readAt !== null])).toEqual([
      ["4", "12", true],
      ["4", "13", true],
      ["5", "1", false],
    ]);

    // Sofía se da de baja: su lectura ya no cuenta, ni su lote (sin residente).
    await sql.exec(`update residents set deleted_at = utc_timestamp(), deleted_by = '${ADMIN}' where id = '${L2_RESIDENT}'`);
    expect(await summary()).toEqual({ read: 1, total: 2 });
  });

  it("el borrador no tiene lecturas en el panel", async () => {
    await createCircularDraft(db, staff(), draft(), NOW);
    expect((await listStaffCirculars(db, staff(), { status: undefined, page: 1 })).rows[0]?.reads).toBeNull();
  });
});

describe("numeración", () => {
  it("dos publicaciones a la vez no repiten número, y publicar dos veces la misma no gasta otro", async () => {
    const a = await createCircularDraft(db, staff(), draft(), NOW);
    const b = await createCircularDraft(db, staff(), draft(), NOW);
    const c = await createCircularDraft(db, staff(), draft(), NOW);
    const results = await Promise.allSettled([
      publishCircular(db, staff(), a.id, NOW),
      publishCircular(db, staff(), b.id, NOW),
      publishCircular(db, staff(), a.id, NOW),
      publishCircular(db, staff(), c.id, NOW),
    ]);
    const numbers = results.flatMap((r) => (r.status === "fulfilled" ? [r.value.number] : [])).sort();
    expect(numbers).toEqual([1, 2, 3]);
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(failed).toHaveLength(1);
    expect(failed[0]?.reason).toBeInstanceOf(UserError);
    expect(await rows(`select number from circulars order by number`)).toEqual([1, 2, 3].map((number) => ({ number })));
  });

  it("consecutivo independiente por proyecto", async () => {
    await published();
    expect((await published({}, staff("admin", { projectId: P2 }))).number).toBe(1);
  });
});

describe("permisos y aislamiento", () => {
  it("consejo y contador solo leen, también los borradores y las lecturas", async () => {
    const { id: draftId } = await createCircularDraft(db, staff(), draft(), NOW);
    await setCircularPdf(db, staff(), draftId, { fileName: FILE_NAME, pdf: SAMPLE_PDF }, NOW);
    const pub = await published();
    for (const role of ["consejo", "contador"] as const) {
      const session = staff(role);
      expect((await listStaffCirculars(db, session, { status: undefined, page: 1 })).total).toBe(2);
      expect((await getStaffCircular(db, session, draftId))?.status).toBe("draft");
      expect((await getStaffCircular(db, session, pub.id))?.lotReads).toHaveLength(3);
      expect((await staffCircularPdf(db, session, draftId))?.fileName).toBe(FILE_NAME);
      expect(await countCircularRecipients(db, session, draftId)).toBe(3);
      expect(await listProjectBlocks(db, session)).toEqual(["4", "5"]);
      await expect(createCircularDraft(db, session, draft(), NOW)).rejects.toThrow(ForbiddenError);
      await expect(updateCircularDraft(db, session, draftId, draft(), NOW)).rejects.toThrow(ForbiddenError);
      await expect(deleteCircularDraft(db, session, draftId)).rejects.toThrow(ForbiddenError);
      await expect(setCircularPdf(db, session, draftId, { fileName: FILE_NAME, pdf: SAMPLE_PDF }, NOW)).rejects.toThrow(ForbiddenError);
      await expect(removeCircularPdf(db, session, draftId)).rejects.toThrow(ForbiddenError);
      await expect(isProjectDraft(db, session, draftId)).rejects.toThrow(ForbiddenError);
      await expect(publishCircular(db, session, draftId, NOW)).rejects.toThrow(ForbiddenError);
      await expect(withdrawCircular(db, session, pub.id, REASON, NOW)).rejects.toThrow(ForbiddenError);
    }
    // El superadmin gestiona.
    await expect(publishCircular(db, staff("superadmin"), draftId, NOW)).resolves.toEqual({ number: 2 });
  });

  it("el panel de otro proyecto no ve ni toca las circulares del proyecto", async () => {
    const { id } = await createCircularDraft(db, staff(), draft(), NOW);
    await setCircularPdf(db, staff(), id, { fileName: FILE_NAME, pdf: SAMPLE_PDF }, NOW);
    const p2 = staff("admin", { projectId: P2 });
    expect(await getStaffCircular(db, p2, id)).toBeNull();
    expect(await staffCircularPdf(db, p2, id)).toBeNull();
    expect(await isProjectDraft(db, p2, id)).toBe(false);
    expect((await listStaffCirculars(db, p2, { status: undefined, page: 1 })).total).toBe(0);
    await expect(updateCircularDraft(db, p2, id, draft(), NOW)).rejects.toThrow("no existe");
    await expect(publishCircular(db, p2, id, NOW)).rejects.toThrow("no existe");
    await expect(deleteCircularDraft(db, p2, id)).rejects.toThrow("no existe");
    await expect(setCircularPdf(db, p2, id, { fileName: FILE_NAME, pdf: SAMPLE_PDF }, NOW)).rejects.toThrow("no existe");
  });

  it("una sesión del panel no sirve en el portal ni al revés", async () => {
    const { id } = await published();
    const asResident = { ...residentSession(), role: "admin" } as unknown as ReturnType<typeof residentSession>;
    await expect(listResidentCirculars(db, asResident)).rejects.toThrow(ForbiddenError);
    await expect(markCircularRead(db, asResident, id, NOW)).rejects.toThrow(ForbiddenError);
    const asStaff = { ...staff(), role: "residente" } as unknown as ProjectSession;
    await expect(getStaffCircular(db, asStaff, id)).rejects.toThrow(ForbiddenError);
  });

  it("filtro por estado en el panel", async () => {
    await createCircularDraft(db, staff(), draft(), NOW);
    const pub = await published();
    const gone = await published();
    await withdrawCircular(db, staff(), gone.id, REASON, NOW);
    const ids = async (status?: "draft" | "published" | "withdrawn") =>
      (await listStaffCirculars(db, staff(), { status, page: 1 })).rows.map((r) => r.status);
    // Primero los borradores.
    expect((await ids())[0]).toBe("draft");
    expect((await ids()).sort()).toEqual(["draft", "published", "withdrawn"]);
    expect(await ids("published")).toEqual(["published"]);
    expect(await ids("withdrawn")).toEqual(["withdrawn"]);
    expect((await listStaffCirculars(db, staff(), { status: "published", page: 1 })).rows[0]?.id).toBe(pub.id);
  });
});

describe("audit_log", () => {
  it("registra crear, editar, el PDF, publicar, retirar y borrar, sin título, texto, motivo ni nombre del archivo", async () => {
    const { id } = await createCircularDraft(db, staff(), draft({ audience: "blocks", blocks: ["4"] }), NOW);
    await updateCircularDraft(db, staff(), id, draft({ audience: "blocks", blocks: ["4", "5"], important: true }), NOW);
    await setCircularPdf(db, staff(), id, { fileName: FILE_NAME, pdf: SAMPLE_PDF }, NOW);
    await publishCircular(db, staff(), id, NOW);
    await markCircularRead(db, residentSession(), id, NOW);
    await withdrawCircular(db, staff(), id, REASON, NOW);
    const other = await createCircularDraft(db, staff(), draft(), NOW);
    await deleteCircularDraft(db, staff(), other.id);

    const log = await rows<{ action: string; before: unknown; after: unknown; entity_id: string }>(
      `select action, entity_id, \`before\`, \`after\` from audit_log where entity_type = 'circular' order by created_at, action`,
    );
    expect(log.map((l) => l.action).sort()).toEqual(
      [
        "circular.created",
        "circular.updated",
        "circular.attachment_set",
        "circular.published",
        "circular.withdrawn",
        "circular.created",
        "circular.deleted",
      ].sort(),
    );
    const text = JSON.stringify(log);
    for (const secret of [TITLE, "Corte", "sábado", "Señores", REASON, "equivocada", FILE_NAME, "aviso"]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('"status":"withdrawn"');
    expect(text).toContain('"blocks":["4","5"]');
    // La lectura no va al audit_log.
    expect(await rows(`select count(*) as n from audit_log where action like '%read%'`)).toEqual([{ n: 0 }]);
  });
});
