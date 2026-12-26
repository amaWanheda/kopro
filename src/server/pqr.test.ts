import { beforeEach, describe, expect, it } from "vitest";

import { PQR_STATUSES, type PqrStatus } from "@/config/pqr";
import { GPS_SENTINEL, jpegWithGps, SAMPLE_JPEG } from "@/test/jpeg";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { ADMIN, handOverL1ToPedro, L1, L2, L3, NOW, P1, P2, pedroSession, R1, residentSession, seedPaymentsFixture } from "@/test/payments-fixture";

import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { UserError } from "./errors";
import {
  addPqrNote,
  answerPqr,
  bogotaDayStart,
  closePqr,
  createResidentPqr,
  getPqrSettings,
  getPqrSummary,
  getResidentPqr,
  getStaffPqr,
  isPqrOverdue,
  listResidentPqrs,
  listStaffPqrs,
  nextPqrStatus,
  type PqrEvent,
  pqrDueOn,
  replyAsResident,
  residentPhoto,
  savePqrSettings,
  staffPhoto,
  startPqr,
} from "./pqr";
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

const SUBJECT = "Fuga de agua en la portería";
const DESCRIPTION = "Hay una fuga\nfrente al lote desde el lunes.";
const ANSWER = "Mañana va el fontanero a revisarla.";
const NOTE = "Nota interna: el proveedor cobra aparte.";
const REPLY = "Gracias, quedo atento.";

const input = (over: Partial<{ type: "petition" | "complaint" | "claim"; subject: string; description: string }> = {}) => ({
  type: "complaint" as const,
  subject: SUBJECT,
  description: DESCRIPTION,
  ...over,
});

/** Laura crea una PQR el 18/12/2026 a las 10 a. m. (Bogotá). */
const create = (photos: Buffer[] = [], now = NOW, session = residentSession()) => createResidentPqr(db, session, input(), photos, now);

const filters = (over: Partial<Parameters<typeof listStaffPqrs>[2]> = {}) => ({
  status: undefined,
  type: undefined,
  overdue: false,
  q: undefined,
  page: 1,
  ...over,
});

const L2_RESIDENT = "30000000-0000-4000-8000-000000000005";
const P2_RESIDENT = "30000000-0000-4000-8000-000000000006";

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  await sql.exec(`
    insert into residents (id, project_id, full_name, document_hash, document_last4) values
      ('${L2_RESIDENT}', '${P1}', 'Sofía Mora', '${"d".repeat(64)}', '1212'),
      ('${P2_RESIDENT}', '${P2}', 'Marta Díaz', '${"e".repeat(64)}', '3434');
    insert into lot_residents (project_id, lot_id, resident_id, relation) values
      ('${P1}', '${L2}', '${L2_RESIDENT}', 'owner'), ('${P2}', '${L3}', '${P2_RESIDENT}', 'owner');
  `);
});

describe("plazo de respuesta (funciones puras)", () => {
  it("cuenta días calendario desde el día siguiente al de creación; el último día cuenta entero", () => {
    const created = new Date("2026-12-18T15:00:00Z");
    expect(pqrDueOn(created, 15)).toBe("2027-01-02");
    expect(isPqrOverdue({ status: "received", answeredAt: null, dueOn: "2027-01-02" }, "2027-01-02")).toBe(false);
    expect(isPqrOverdue({ status: "received", answeredAt: null, dueOn: "2027-01-02" }, "2027-01-03")).toBe(true);
    expect(isPqrOverdue({ status: "in_progress", answeredAt: null, dueOn: "2027-01-02" }, "2027-01-03")).toBe(true);
  });

  it("cambio de mes y de año", () => {
    expect(pqrDueOn(new Date("2026-01-20T15:00:00Z"), 15)).toBe("2026-02-04");
    expect(pqrDueOn(new Date("2026-02-20T15:00:00Z"), 10)).toBe("2026-03-02");
    expect(pqrDueOn(new Date("2026-12-31T15:00:00Z"), 1)).toBe("2027-01-01");
    expect(pqrDueOn(new Date("2026-12-20T15:00:00Z"), 60)).toBe("2027-02-18");
  });

  it("usa el día de Bogotá cerca de la medianoche, no el de UTC", () => {
    // 30/12 a las 11:59 p. m. en Bogotá (ya 31/12 en UTC).
    expect(pqrDueOn(new Date("2026-12-31T04:59:59Z"), 1)).toBe("2026-12-31");
    // 31/12 a las 12:00 a. m. en Bogotá.
    expect(pqrDueOn(new Date("2026-12-31T05:00:00Z"), 1)).toBe("2027-01-01");
    expect(bogotaDayStart("2026-12-31").toISOString()).toBe("2026-12-31T05:00:00.000Z");
  });

  it("respondida o cerrada nunca está vencida", () => {
    expect(isPqrOverdue({ status: "answered", answeredAt: NOW, dueOn: "2026-01-01" }, "2026-12-18")).toBe(false);
    expect(isPqrOverdue({ status: "in_progress", answeredAt: NOW, dueOn: "2026-01-01" }, "2026-12-18")).toBe(false);
    expect(isPqrOverdue({ status: "closed", answeredAt: NOW, dueOn: "2026-01-01" }, "2026-12-18")).toBe(false);
  });
});

describe("cambios de estado (función pura)", () => {
  const allowed: [PqrStatus, boolean, PqrEvent, PqrStatus][] = [
    ["received", false, "start", "in_progress"],
    ["received", false, "staff_reply", "answered"],
    ["in_progress", false, "staff_reply", "answered"],
    ["answered", true, "staff_reply", "answered"],
    ["in_progress", true, "staff_reply", "answered"],
    ["received", false, "note", "received"],
    ["answered", true, "note", "answered"],
    ["received", false, "resident_reply", "received"],
    ["in_progress", false, "resident_reply", "in_progress"],
    ["answered", true, "resident_reply", "in_progress"],
    ["answered", true, "close", "closed"],
    ["in_progress", true, "close", "closed"],
  ];
  it.each(allowed)("%s (respondida: %s) + %s → %s", (from, answered, event, to) => {
    expect(nextPqrStatus(from, answered, event)).toBe(to);
  });

  const forbidden: [PqrStatus, boolean, PqrEvent, string][] = [
    ["in_progress", false, "start", "Solo una PQR recibida"],
    ["answered", true, "start", "Solo una PQR recibida"],
    ["received", false, "close", "Responde la PQR antes de cerrarla."],
    ["in_progress", false, "close", "Responde la PQR antes de cerrarla."],
    ...(["start", "staff_reply", "note", "resident_reply", "close"] as const).map(
      (event): [PqrStatus, boolean, PqrEvent, string] => ["closed", true, event, "La PQR está cerrada"],
    ),
  ];
  it.each(forbidden)("%s (respondida: %s) + %s: prohibido", (from, answered, event, message) => {
    expect(() => nextPqrStatus(from, answered, event)).toThrow(UserError);
    expect(() => nextPqrStatus(from, answered, event)).toThrow(message);
  });

  it("ningún estado vuelve a «Recibida»", () => {
    for (const from of PQR_STATUSES) {
      for (const event of ["start", "staff_reply", "note", "resident_reply", "close"] as const) {
        try {
          const to = nextPqrStatus(from, true, event);
          if (from !== "received") expect(to).not.toBe("received");
        } catch (error) {
          expect(error).toBeInstanceOf(UserError);
        }
      }
    }
  });
});

describe("crear una PQR", () => {
  it("guarda la PQR, su primer mensaje y sus fotos con el número y la fecha límite", async () => {
    const created = await create([SAMPLE_JPEG]);
    expect(created).toMatchObject({ number: 1, dueOn: "2027-01-02" });
    expect(await rows(`select number, status, type, subject, response_days, due_on, lot_id, resident_id from pqr_requests`)).toEqual([
      { number: 1, status: "received", type: "complaint", subject: SUBJECT, response_days: 15, due_on: expect.anything(), lot_id: L1, resident_id: R1 },
    ]);
    expect(await rows(`select author, visibility, body, resident_id from pqr_messages`)).toEqual([
      { author: "resident", visibility: "public", body: DESCRIPTION, resident_id: R1 },
    ]);
    expect(await rows(`select position, width, height from pqr_attachments`)).toEqual([{ position: 1, width: 24, height: 16 }]);
    expect((await create()).number).toBe(2);
  });

  it("la foto se guarda sin la ubicación", async () => {
    const { id } = await create([jpegWithGps()]);
    const [stored] = await rows<{ jpeg: Buffer }>(`select jpeg from pqr_attachments`);
    expect(Buffer.from(stored?.jpeg ?? []).includes(GPS_SENTINEL)).toBe(false);
    const detail = await getResidentPqr(db, residentSession(), id);
    const photo = await residentPhoto(db, residentSession(), id, detail?.photos[0]?.id ?? "");
    expect(photo?.includes(GPS_SENTINEL)).toBe(false);
    expect(photo?.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });

  it("un archivo falso, una foto enorme o una cuarta foto: no se guarda nada", async () => {
    await expect(create([Buffer.from("no es un jpeg")])).rejects.toThrow("JPEG válida");
    await expect(create([Buffer.alloc(300 * 1024 + 1, 1)])).rejects.toThrow("300 KB");
    await expect(create([SAMPLE_JPEG, SAMPLE_JPEG, SAMPLE_JPEG, SAMPLE_JPEG])).rejects.toThrow("máximo 3 fotos");
    expect(await rows(`select id from pqr_requests`)).toEqual([]);
    expect(await rows(`select id from pqr_attachments`)).toEqual([]);
  });

  it("dos creaciones a la vez no repiten número", async () => {
    const created = await Promise.all([create(), create(), create(), create(undefined, NOW, pedroSessionOnL2())]);
    expect(created.map((c) => c.number).sort()).toEqual([1, 2, 3, 4]);
    expect(await rows(`select number from pqr_requests order by number`)).toEqual([1, 2, 3, 4].map((number) => ({ number })));
  });

  it("consecutivo independiente por proyecto", async () => {
    await create();
    const other = await createResidentPqr(db, p2Session(), input(), [], NOW);
    expect(other.number).toBe(1);
  });

  it("máximo 5 PQR nuevas por residente al día (día de Bogotá)", async () => {
    for (let i = 0; i < 5; i++) await create();
    await expect(create()).rejects.toThrow("máximo 5 PQR al día");
    // Otro residente no se ve afectado.
    await expect(create(undefined, NOW, pedroSessionOnL2())).resolves.toMatchObject({ number: 6 });
    // 11:59 p. m. del mismo día en Bogotá: sigue siendo el mismo día.
    await expect(create(undefined, new Date("2026-12-19T04:59:00Z"))).rejects.toThrow("máximo 5 PQR al día");
    // 12:00 a. m. del día siguiente.
    await expect(create(undefined, new Date("2026-12-19T05:00:00Z"))).resolves.toMatchObject({ number: 7 });
  });

  it("sin el lote (lo dejó o se dio de baja) no puede crear", async () => {
    await handOverL1ToPedro(sql);
    await expect(create()).rejects.toThrow("no están disponibles");
  });
});

/** Sofía, residente de L2 (mismo proyecto, otro lote). */
const pedroSessionOnL2 = () =>
  residentSession({ residentId: L2_RESIDENT, lotId: L2, sessionId: "50000000-0000-4000-8000-000000000005", userName: "Sofía", lotLabel: "Manzana 4 · Lote 13" });
const p2Session = () =>
  residentSession({ residentId: P2_RESIDENT, lotId: L3, projectId: P2, projectName: "Proyecto B", sessionId: "50000000-0000-4000-8000-000000000006", userName: "Marta" });

describe("plazo del proyecto", () => {
  it("15 días al inicio; cambiarlo no altera las PQR ya creadas", async () => {
    expect(await getPqrSettings(db, staff())).toEqual({ responseDays: 15, isDefault: true });
    const first = await create();
    await savePqrSettings(db, staff(), 30);
    expect(await getPqrSettings(db, staff())).toEqual({ responseDays: 30, isDefault: false });
    const second = await create();
    expect(second.dueOn).toBe("2027-01-17");
    expect((await getStaffPqr(db, staff(), first.id, "2026-12-18"))?.dueOn).toBe("2027-01-02");
    await savePqrSettings(db, staff(), 1);
    expect((await getStaffPqr(db, staff(), second.id, "2026-12-18"))?.dueOn).toBe("2027-01-17");
  });

  it("solo entre 1 y 60 en la base", async () => {
    await expect(sql.exec(`insert into pqr_settings (project_id, response_days, updated_by) values ('${P1}', 61, '${ADMIN}')`)).rejects.toThrow();
    await expect(sql.exec(`insert into pqr_settings (project_id, response_days, updated_by) values ('${P1}', 0, '${ADMIN}')`)).rejects.toThrow();
  });
});

describe("conversación y estados", () => {
  it("flujo completo: recibida → en trámite → respondida → en trámite → respondida → cerrada", async () => {
    const { id } = await create();
    await expect(closePqr(db, staff(), id, NOW)).rejects.toThrow("Responde la PQR antes de cerrarla.");
    expect(await startPqr(db, staff(), id, NOW)).toEqual({ status: "in_progress" });
    await expect(startPqr(db, staff(), id, NOW)).rejects.toThrow("Solo una PQR recibida");
    expect(await addPqrNote(db, staff(), id, NOTE, NOW)).toEqual({ status: "in_progress" });
    expect(await answerPqr(db, staff(), id, ANSWER, NOW)).toEqual({ status: "answered" });
    expect(await replyAsResident(db, residentSession(), id, REPLY, NOW)).toEqual({ status: "in_progress" });
    expect(await replyAsResident(db, residentSession(), id, REPLY, NOW)).toEqual({ status: "in_progress" });
    expect(await answerPqr(db, staff(), id, ANSWER, NOW)).toEqual({ status: "answered" });
    expect(await closePqr(db, staff(), id, NOW)).toEqual({ status: "closed" });

    // Una cerrada no se reabre ni admite mensajes.
    await expect(closePqr(db, staff(), id, NOW)).rejects.toThrow("cerrada");
    await expect(startPqr(db, staff(), id, NOW)).rejects.toThrow("cerrada");
    await expect(answerPqr(db, staff(), id, ANSWER, NOW)).rejects.toThrow("cerrada");
    await expect(addPqrNote(db, staff(), id, NOTE, NOW)).rejects.toThrow("cerrada");
    await expect(replyAsResident(db, residentSession(), id, REPLY, NOW)).rejects.toThrow("cerrada");
    expect(await rows(`select count(*) as n from pqr_messages`)).toEqual([{ n: 6 }]);
  });

  it("la primera respuesta cumple el plazo y queda fija", async () => {
    const { id } = await create();
    await answerPqr(db, staff(), id, ANSWER, new Date("2026-12-20T15:00:00Z"));
    await answerPqr(db, staff(), id, ANSWER, new Date("2026-12-22T15:00:00Z"));
    const [row] = await rows<{ answered_at: Date }>(`select answered_at from pqr_requests`);
    expect(new Date(row?.answered_at ?? 0).toISOString().slice(0, 10)).toBe("2026-12-20");
  });

  it("vencida en el panel: sin respuesta tras la fecha límite; deja de estarlo al responder", async () => {
    const { id } = await create();
    expect((await getStaffPqr(db, staff(), id, "2027-01-02"))?.overdue).toBe(false);
    expect((await getStaffPqr(db, staff(), id, "2027-01-03"))?.overdue).toBe(true);
    expect((await listStaffPqrs(db, staff(), filters({ overdue: true }), "2027-01-03")).total).toBe(1);
    expect(await getPqrSummary(db, staff(), "2027-01-03")).toEqual({ awaiting: 1, overdue: 1 });
    await startPqr(db, staff(), id, NOW);
    expect(await getPqrSummary(db, staff(), "2027-01-03")).toEqual({ awaiting: 1, overdue: 1 });
    await answerPqr(db, staff(), id, ANSWER, new Date("2027-01-03T15:00:00Z"));
    expect((await getStaffPqr(db, staff(), id, "2027-01-03"))?.overdue).toBe(false);
    expect(await getPqrSummary(db, staff(), "2027-01-03")).toEqual({ awaiting: 0, overdue: 0 });
    // El estado guardado nunca fue «vencida».
    expect(await rows(`select status from pqr_requests`)).toEqual([{ status: "answered" }]);
  });

  it("máximo 20 mensajes por residente al día, aparte de la descripción de cada PQR", async () => {
    const { id } = await create();
    for (let i = 0; i < 20; i++) await replyAsResident(db, residentSession(), id, `${REPLY} ${i}`, NOW);
    await expect(replyAsResident(db, residentSession(), id, REPLY, NOW)).rejects.toThrow("máximo 20 mensajes al día");
    await expect(replyAsResident(db, residentSession(), id, REPLY, new Date("2026-12-19T05:00:00Z"))).resolves.toBeDefined();
  });
});

describe("en la base", () => {
  it("mensajes y fotos no se editan ni se borran; la PQR no se borra ni cambia lo que no es su estado", async () => {
    const { id } = await create([SAMPLE_JPEG]);
    await expect(sql.exec(`update pqr_messages set body = 'otro'`)).rejects.toThrow("no se editan");
    await expect(sql.exec(`delete from pqr_messages`)).rejects.toThrow("no se borran");
    await expect(sql.exec(`update pqr_attachments set position = 2`)).rejects.toThrow("no se editan");
    await expect(sql.exec(`delete from pqr_attachments`)).rejects.toThrow("no se borran");
    await expect(sql.exec(`delete from pqr_requests`)).rejects.toThrow("no se borran");
    await expect(sql.exec(`update pqr_requests set subject = 'otro'`)).rejects.toThrow("solo cambian el estado");
    await expect(sql.exec(`update pqr_requests set due_on = '2030-01-01'`)).rejects.toThrow("solo cambian el estado");
    await startPqr(db, staff(), id, NOW);
    await expect(sql.exec(`update pqr_requests set status = 'received'`)).rejects.toThrow("solo cambian el estado");
  });

  it("una cerrada no vuelve atrás ni admite mensajes, ni siquiera por SQL", async () => {
    const { id } = await create();
    await answerPqr(db, staff(), id, ANSWER, NOW);
    await closePqr(db, staff(), id, NOW);
    await expect(sql.exec(`update pqr_requests set status = 'answered', closed_at = null, closed_by = null`)).rejects.toThrow("cerrada");
    await expect(
      sql.exec(`insert into pqr_messages (id, project_id, request_id, author, user_id, visibility, body)
                values (uuid(), '${P1}', '${id}', 'staff', '${ADMIN}', 'internal', 'x')`),
    ).rejects.toThrow("cerrada");
  });

  it("checks: cerrar sin respuesta, nota interna del residente, autor doble, foto después de crear", async () => {
    const { id } = await create();
    await expect(sql.exec(`update pqr_requests set status = 'closed', closed_at = now(), closed_by = '${ADMIN}'`)).rejects.toThrow();
    await expect(
      sql.exec(`insert into pqr_messages (id, project_id, request_id, author, resident_id, visibility, body)
                values (uuid(), '${P1}', '${id}', 'resident', '${R1}', 'internal', 'x')`),
    ).rejects.toThrow();
    await expect(
      sql.exec(`insert into pqr_messages (id, project_id, request_id, author, resident_id, user_id, visibility, body)
                values (uuid(), '${P1}', '${id}', 'staff', '${R1}', '${ADMIN}', 'public', 'x')`),
    ).rejects.toThrow();
    await expect(
      sql.exec(`insert into pqr_messages (id, project_id, request_id, author, resident_id, visibility, body)
                values (uuid(), '${P1}', '${id}', 'resident', '${L2_RESIDENT}', 'public', 'x')`),
    ).rejects.toThrow("solo escribe en sus PQR");
    await startPqr(db, staff(), id, NOW);
    await expect(
      sql.query(`insert into pqr_attachments (id, project_id, request_id, position, jpeg, width, height) values (uuid(), ?, ?, 1, ?, 24, 16)`, [P1, id, SAMPLE_JPEG]),
    ).rejects.toThrow("solo se adjuntan al crear");
  });
});

describe("aislamiento", () => {
  it("un residente no ve ni descarga nada de otro lote, de otro residente del mismo lote ni de otro proyecto", async () => {
    const laura = await create([SAMPLE_JPEG]);
    const lauraPhoto = (await getResidentPqr(db, residentSession(), laura.id))?.photos[0]?.id ?? "";
    const sofia = await create([SAMPLE_JPEG], NOW, pedroSessionOnL2());
    const marta = await createResidentPqr(db, p2Session(), input(), [SAMPLE_JPEG], NOW);

    // Otro lote del mismo proyecto.
    expect((await listResidentPqrs(db, pedroSessionOnL2())).map((p) => p.id)).toEqual([sofia.id]);
    expect(await getResidentPqr(db, pedroSessionOnL2(), laura.id)).toBeNull();
    expect(await residentPhoto(db, pedroSessionOnL2(), laura.id, lauraPhoto)).toBeNull();
    await expect(replyAsResident(db, pedroSessionOnL2(), laura.id, REPLY, NOW)).rejects.toThrow("La PQR no existe.");
    // Otro proyecto.
    expect((await listResidentPqrs(db, p2Session())).map((p) => p.id)).toEqual([marta.id]);
    expect(await getResidentPqr(db, p2Session(), laura.id)).toBeNull();
    expect(await residentPhoto(db, p2Session(), laura.id, lauraPhoto)).toBeNull();
    // El panel de otro proyecto tampoco la ve.
    const p2Staff = staff("admin", { projectId: P2 });
    expect(await getStaffPqr(db, p2Staff, laura.id, "2026-12-18")).toBeNull();
    expect(await staffPhoto(db, p2Staff, laura.id, lauraPhoto)).toBeNull();
    await expect(answerPqr(db, p2Staff, laura.id, ANSWER, NOW)).rejects.toThrow("La PQR no existe.");

    // Otro residente del mismo lote (Pedro recibe L1): no ve las de Laura, y Laura deja de verlas.
    await handOverL1ToPedro(sql);
    expect(await listResidentPqrs(db, pedroSession())).toEqual([]);
    expect(await getResidentPqr(db, pedroSession(), laura.id)).toBeNull();
    expect(await residentPhoto(db, pedroSession(), laura.id, lauraPhoto)).toBeNull();
    await expect(replyAsResident(db, pedroSession(), laura.id, REPLY, NOW)).rejects.toThrow("La PQR no existe.");
    expect(await listResidentPqrs(db, residentSession())).toEqual([]);
    expect(await getResidentPqr(db, residentSession(), laura.id)).toBeNull();
    expect(await residentPhoto(db, residentSession(), laura.id, lauraPhoto)).toBeNull();

    // En el panel sigue, con el aviso.
    const inPanel = await getStaffPqr(db, staff(), laura.id, "2026-12-18");
    expect(inPanel).toMatchObject({ residentLeft: true, residentName: "Laura Gómez" });
    expect((await staffPhoto(db, staff(), laura.id, lauraPhoto))?.length).toBeGreaterThan(0);
    const listed = await listStaffPqrs(db, staff(), filters(), "2026-12-18");
    expect(listed.rows.find((r) => r.id === laura.id)?.residentLeft).toBe(true);
    expect(listed.rows.find((r) => r.id === sofia.id)?.residentLeft).toBe(false);
  });

  it("un residente dado de baja ya no ve sus PQR", async () => {
    const { id } = await create();
    await sql.exec(`update residents set deleted_at = utc_timestamp(), deleted_by = '${ADMIN}' where id = '${R1}'`);
    expect(await listResidentPqrs(db, residentSession())).toEqual([]);
    expect(await getResidentPqr(db, residentSession(), id)).toBeNull();
    expect((await getStaffPqr(db, staff(), id, "2026-12-18"))?.residentLeft).toBe(true);
  });

  it("las notas internas no llegan al portal: ni en los datos que devuelve el servidor", async () => {
    const { id } = await create();
    await addPqrNote(db, staff(), id, NOTE, new Date(NOW.getTime() + 60_000));
    await answerPqr(db, staff(), id, ANSWER, new Date(NOW.getTime() + 120_000));
    const detail = await getResidentPqr(db, residentSession(), id);
    const payload = JSON.stringify(detail);
    expect(payload).not.toContain(NOTE);
    expect(payload).not.toContain("internal");
    expect(payload).not.toContain("Ana");
    expect(payload).not.toContain(ADMIN);
    expect(detail?.messages.map((m) => [m.author, m.body])).toEqual([
      ["resident", DESCRIPTION],
      ["staff", ANSWER],
    ]);
    // El panel sí las ve, diferenciadas.
    const staffView = await getStaffPqr(db, staff("consejo"), id, "2026-12-18");
    expect(staffView?.messages.map((m) => m.visibility)).toEqual(["public", "internal", "public"]);
  });
});

describe("permisos", () => {
  it("consejo y contador solo leen, notas internas incluidas", async () => {
    const { id } = await create();
    await addPqrNote(db, staff(), id, NOTE, NOW);
    for (const role of ["consejo", "contador"] as const) {
      const session = staff(role);
      expect((await listStaffPqrs(db, session, filters(), "2026-12-18")).total).toBe(1);
      expect((await getStaffPqr(db, session, id, "2026-12-18"))?.messages).toHaveLength(2);
      expect(await getPqrSettings(db, session)).toMatchObject({ responseDays: 15 });
      expect(await getPqrSummary(db, session, "2026-12-18")).toEqual({ awaiting: 1, overdue: 0 });
      await expect(startPqr(db, session, id, NOW)).rejects.toThrow(ForbiddenError);
      await expect(answerPqr(db, session, id, ANSWER, NOW)).rejects.toThrow(ForbiddenError);
      await expect(addPqrNote(db, session, id, NOTE, NOW)).rejects.toThrow(ForbiddenError);
      await expect(closePqr(db, session, id, NOW)).rejects.toThrow(ForbiddenError);
      await expect(savePqrSettings(db, session, 20)).rejects.toThrow(ForbiddenError);
    }
    // El superadmin gestiona.
    await expect(startPqr(db, staff("superadmin"), id, NOW)).resolves.toEqual({ status: "in_progress" });
  });

  it("una sesión del panel no sirve en el portal", async () => {
    const asResident = { ...residentSession(), role: "admin" } as unknown as ReturnType<typeof residentSession>;
    await expect(createResidentPqr(db, asResident, input(), [], NOW)).rejects.toThrow(ForbiddenError);
    await expect(listResidentPqrs(db, asResident)).rejects.toThrow(ForbiddenError);
  });
});

describe("lista del panel", () => {
  it("primero las vencidas, luego las más próximas a vencer, luego respondidas y cerradas; filtros y búsqueda", async () => {
    await savePqrSettings(db, staff(), 10);
    const a = await create(); // vence 28/12
    await savePqrSettings(db, staff(), 2);
    const b = await create(); // vence 20/12
    await savePqrSettings(db, staff(), 5);
    const c = await create(undefined, NOW, pedroSessionOnL2()); // vence 23/12, lote 4-13
    const d = await create(); // vence 23/12
    await answerPqr(db, staff(), d.id, ANSWER, NOW);
    await closePqr(db, staff(), d.id, NOW);
    await savePqrSettings(db, staff(), 30);
    const e = await createResidentPqr(db, residentSession(), input({ type: "petition" }), [], NOW);
    await answerPqr(db, staff(), e.id, ANSWER, NOW);

    const today = "2026-12-21";
    const list = await listStaffPqrs(db, staff(), filters(), today);
    expect(list.rows.map((r) => r.number)).toEqual([b.number, c.number, a.number, e.number, d.number]);
    expect(list.rows.map((r) => r.overdue)).toEqual([true, false, false, false, false]);

    const ids = async (over: Parameters<typeof filters>[0]) => (await listStaffPqrs(db, staff(), filters(over), today)).rows.map((r) => r.id);
    expect(await ids({ overdue: true })).toEqual([b.id]);
    expect(await ids({ status: "closed" })).toEqual([d.id]);
    expect(await ids({ type: "petition" })).toEqual([e.id]);
    expect(await ids({ q: `PQR-${c.number}` })).toEqual([c.id]);
    expect(await ids({ q: "pqr 3" })).toEqual([c.id]);
    expect(await ids({ q: "4-13" })).toEqual([c.id]);
    expect((await ids({ q: "13" })).sort()).toEqual([c.id].sort());
    expect(await ids({ q: "zzz-zzz-zzz" })).toEqual([]);
  });
});

describe("audit_log", () => {
  it("registra crear, tramitar, responder, anotar, cerrar y cambiar el plazo, sin textos ni nombres", async () => {
    const { id } = await create([jpegWithGps()]);
    await startPqr(db, staff(), id, NOW);
    await addPqrNote(db, staff(), id, NOTE, NOW);
    await answerPqr(db, staff(), id, ANSWER, NOW);
    await replyAsResident(db, residentSession(), id, REPLY, NOW);
    await answerPqr(db, staff(), id, ANSWER, NOW);
    await closePqr(db, staff(), id, NOW);
    await savePqrSettings(db, staff(), 20);

    const log = await rows<{ action: string; before: unknown; after: unknown }>(
      `select action, \`before\`, \`after\` from audit_log where entity_type in ('pqr_request', 'pqr_settings') order by created_at, action`,
    );
    expect(log.map((l) => l.action).sort()).toEqual(
      ["pqr.created", "pqr.started", "pqr.noted", "pqr.answered", "pqr.resident_replied", "pqr.answered", "pqr.closed", "pqr_settings.changed"].sort(),
    );
    const text = JSON.stringify(log);
    for (const secret of [SUBJECT, "fuga", DESCRIPTION, ANSWER, NOTE, REPLY, "Laura", "Ana", GPS_SENTINEL, "Exif"]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('"status":"closed"');
    expect(text).toContain('"type":"complaint"');
  });
});
