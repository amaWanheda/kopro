import { beforeEach, describe, expect, it, vi } from "vitest";

import { GATE_RETENTION_DAYS } from "@/config/gate";
import { gateAnnouncementSchema, gateDenialSchema, gateWalkInSchema } from "@/lib/validation/gate";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { ADMIN, L1, L2, L3, P1, P2, R1, R2, residentSession, seedPaymentsFixture } from "@/test/payments-fixture";

import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import {
  cancelGateAnnouncement,
  countResidentPendingPackages,
  createGateAnnouncement,
  deliverPackage,
  getGateBoard,
  getGateHistory,
  getResidentGateView,
  purgeGateData,
  receivePackage,
  recordAnnouncedEntry,
  recordDenial,
  recordExit,
  recordWalkIn,
  returnPackage,
  voidVisit,
} from "./gate";
import { sweepGateData } from "./jobs/gate";
import type { JobStep } from "./jobs/invoicing";
import { ForbiddenError } from "./session";

const shared = sharedTestDb();

let sql: TestSql;
let db: Db;

const PORTERO = "90000000-0000-4000-8000-000000000010";
const PORTERO_2 = "90000000-0000-4000-8000-000000000011";
const CONSEJO = "90000000-0000-4000-8000-000000000012";
const CONTADOR = "90000000-0000-4000-8000-000000000013";
const PHONE = "+573001234567";

/** Hora `hh:mm` de Bogotá del día `day` (UTC−5). */
const at = (day: string, time = "10:00") => new Date(new Date(`${day}T${time}:00.000Z`).getTime() + 5 * 3_600_000);

const staff = (role: ProjectSession["role"], projectId = P1): ProjectSession => {
  const ids = { portero: PORTERO, consejo: CONSEJO, contador: CONTADOR, admin: ADMIN, superadmin: ADMIN } as const;
  return { authUserId: ids[role], userName: "Usuario", role, projectId, projectName: "Proyecto" };
};
const laura = () => residentSession();
const pedro = () => residentSession({ residentId: R2, userName: "Pedro" });

const D = "2027-01-10";

const announce = (over: Record<string, unknown> = {}, now = at(D, "08:00"), session = laura()) =>
  createGateAnnouncement(
    db,
    session,
    gateAnnouncementSchema.parse({ kind: "visit", visitorName: "Ana Visitante", plate: "abc-123", startsOn: D, ...over }),
    now,
  );

const walkIn = (over: Record<string, unknown> = {}, now = at(D), session = staff("portero")) =>
  recordWalkIn(db, session, gateWalkInSchema.parse({ lotId: L1, kind: "delivery", visitorName: "Rappi Juan", plate: "", authorizedBy: "resident", ...over }), now);

const one = async <T>(statement: string) => (await sql.query<T>(statement)).rows;

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  await sql.exec(`
    update lot_residents set created_at = '2026-01-01 00:00:00';
    update residents set phone = '${PHONE}', email = 'laura@correo.test' where id = '${R1}';
    insert into users (id, name, email) values
      ('${PORTERO}', 'Vigilante', 'portero@demo.test'), ('${PORTERO_2}', 'Vigilante 2', 'portero2@demo.test'),
      ('${CONSEJO}', 'Consejo', 'consejo@demo.test'), ('${CONTADOR}', 'Contador', 'contador@demo.test');
    insert into staff_members (user_id, role, status) values
      ('${PORTERO}', 'portero', 'active'), ('${PORTERO_2}', 'portero', 'active'),
      ('${CONSEJO}', 'consejo', 'active'), ('${CONTADOR}', 'contador', 'active');
    insert into staff_project_access (user_id, project_id) values
      ('${PORTERO}', '${P1}'), ('${PORTERO}', '${P2}'), ('${PORTERO_2}', '${P1}'), ('${CONSEJO}', '${P1}'), ('${CONTADOR}', '${P1}');
  `);
});

describe("anuncios del residente", () => {
  it("las fechas se cuentan en Bogotá: a las 11:30 p. m. aún es hoy", async () => {
    const late = at(D, "23:30"); // ya es el día siguiente en UTC
    await announce({}, late);
    expect((await getGateBoard(db, staff("portero"), undefined, late)).today).toHaveLength(1);
    // A las 00:30 del día siguiente ya no está vigente.
    expect((await getGateBoard(db, staff("portero"), undefined, at("2027-01-11", "00:30"))).today).toHaveLength(0);
    await expect(announce({ startsOn: "2027-01-09" }, late)).rejects.toThrow("ya pasó");
  });

  it("hasta 60 días de antelación y rangos de hasta 30 días", async () => {
    await expect(announce({ startsOn: "2027-03-11" })).resolves.toBeDefined(); // D + 60
    await expect(announce({ startsOn: "2027-03-12" })).rejects.toThrow("60 días");
    expect(gateAnnouncementSchema.safeParse({ kind: "visit", visitorName: "Ana", startsOn: D, endsOn: "2027-02-08" }).success).toBe(true); // 30 días
    expect(gateAnnouncementSchema.safeParse({ kind: "visit", visitorName: "Ana", startsOn: D, endsOn: "2027-02-09" }).success).toBe(false);
    expect(gateAnnouncementSchema.safeParse({ kind: "visit", visitorName: "Ana", startsOn: D, endsOn: "2027-01-09" }).success).toBe(false);
    expect(gateAnnouncementSchema.safeParse({ kind: "visit", visitorName: "x".repeat(81), startsOn: D }).success).toBe(false);
    // La base también lo exige.
    await expect(
      sql.exec(`insert into gate_announcements (id, project_id, lot_id, resident_id, kind, visitor_name, starts_on, ends_on, created_at)
        values (uuid(), '${P1}', '${L1}', '${R1}', 'visit', 'Ana', '2027-01-10', '2027-02-09', '2027-01-10 13:00:00')`),
    ).rejects.toThrow(/gate_announcements_dates/);
  });

  it("máximo 20 anuncios vigentes", async () => {
    for (let i = 0; i < 20; i++) await announce({ visitorName: `Visita ${i}` });
    await expect(announce()).rejects.toThrow("máximo 20");
    const [first] = await one<{ id: string }>(`select id from gate_announcements limit 1`);
    await cancelGateAnnouncement(db, laura(), first!.id, at(D, "09:00"));
    await expect(announce()).resolves.toBeDefined();
  });

  it("cancelado o vencido no admite entradas; cancelar no cambia las entradas ya registradas", async () => {
    const { id } = await announce({ endsOn: "2027-01-12" });
    const entry = await recordAnnouncedEntry(db, staff("portero"), id, at(D));
    await cancelGateAnnouncement(db, laura(), id, at(D, "11:00"));
    expect(await one(`select inside_marker from gate_visits where id = '${entry.id}'`)).toEqual([{ inside_marker: 1 }]);
    await recordExit(db, staff("portero"), entry.id, at(D, "12:00"));
    await expect(recordAnnouncedEntry(db, staff("portero"), id, at(D, "13:00"))).rejects.toThrow("no está vigente");
    await expect(cancelGateAnnouncement(db, laura(), id, at(D, "13:00"))).rejects.toThrow("ya no está vigente");

    const other = await announce();
    await expect(recordAnnouncedEntry(db, staff("portero"), other.id, at("2027-01-11"))).rejects.toThrow("no está vigente");
    await expect(cancelGateAnnouncement(db, laura(), other.id, at("2027-01-11"))).rejects.toThrow("ya no está vigente");
  });

  it("al dejar el lote o darse de baja, sus anuncios dejan de estar vigentes en ese momento", async () => {
    const { id } = await announce({ endsOn: "2027-01-15" });
    await sql.exec(`delete from lot_residents where lot_id = '${L1}';
      insert into lot_residents (project_id, lot_id, resident_id, relation, created_at) values ('${P1}', '${L1}', '${R2}', 'owner', '2027-01-10 14:00:00')`);
    expect((await getGateBoard(db, staff("portero"), undefined, at(D, "10:00"))).today).toEqual([]);
    await expect(recordAnnouncedEntry(db, staff("portero"), id, at(D, "10:00"))).rejects.toThrow("no está vigente");
    expect(await getResidentGateView(db, laura(), at(D))).toEqual({ announcements: [], visits: [], packages: [] });
    // Si Laura vuelve, su anuncio anterior no revive.
    await sql.exec(`delete from lot_residents where lot_id = '${L1}';
      insert into lot_residents (project_id, lot_id, resident_id, relation, created_at) values ('${P1}', '${L1}', '${R1}', 'owner', '2027-01-10 15:00:00')`);
    expect((await getGateBoard(db, staff("portero"), undefined, at(D, "11:00"))).today).toEqual([]);

    const again = await announce({}, at(D, "11:00"));
    await sql.exec(`update residents set deleted_at = utc_timestamp(), deleted_by = '${ADMIN}' where id = '${R1}'`);
    await expect(recordAnnouncedEntry(db, staff("portero"), again.id, at(D, "12:00"))).rejects.toThrow("no está vigente");
  });
});

describe("visitas en la portería", () => {
  it("un anuncio de varios días admite varias entradas, pero no una nueva sin salida", async () => {
    const { id } = await announce({ endsOn: "2027-01-12" });
    const first = await recordAnnouncedEntry(db, staff("portero"), id, at(D));
    await expect(recordAnnouncedEntry(db, staff("portero"), id, at(D, "10:05"))).rejects.toThrow("ya está adentro");
    await recordExit(db, staff("portero"), first.id, at(D, "11:00"));
    await recordAnnouncedEntry(db, staff("portero"), id, at("2027-01-11"));
    expect(await one(`select count(*) as n from gate_visits where announcement_id = '${id}'`)).toEqual([{ n: 2 }]);
    // Nombre y placa se copian del anuncio; la placa, normalizada.
    expect(await one(`select visitor_name, plate from gate_visits where id = '${first.id}'`)).toEqual([{ visitor_name: "Ana Visitante", plate: "ABC123" }]);
    // El único de la base es la última defensa.
    await expect(
      sql.exec(`insert into gate_visits (id, project_id, lot_id, announcement_id, kind, visitor_name, outcome, recorded_by)
        values (uuid(), '${P1}', '${L1}', '${id}', 'visit', 'Ana', 'entered', '${PORTERO}')`),
    ).rejects.toThrow(/Duplicate/);
  });

  it("dos porteros a la vez no crean dos entradas abiertas", async () => {
    const { id } = await announce();
    const results = await Promise.allSettled([
      recordAnnouncedEntry(db, staff("portero"), id, at(D)),
      recordAnnouncedEntry(db, { ...staff("portero"), authUserId: PORTERO_2 }, id, at(D)),
      recordAnnouncedEntry(db, staff("admin"), id, at(D)),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await one(`select count(*) as n from gate_visits where inside_marker = 1`)).toEqual([{ n: 1 }]);
  });

  it("la salida se registra una sola vez, después de la entrada", async () => {
    const { id } = await walkIn();
    await recordExit(db, staff("portero"), id, at(D, "10:30"));
    await expect(recordExit(db, staff("portero"), id, at(D, "11:00"))).rejects.toThrow("ya se registró");
    await expect(sql.exec(`update gate_visits set exited_at = '2027-01-10 18:00:00' where id = '${id}'`)).rejects.toThrow(/solo se registra la salida/);
    // Con la misma hora que la entrada, la salida queda 1 ms después (el check exige que sea posterior).
    const { id: quick } = await walkIn();
    await recordExit(db, staff("portero"), quick, at(D));
    const [row] = await one<{ ok: number }>(`select exited_at > recorded_at as ok from gate_visits where id = '${quick}'`);
    expect(row?.ok).toBe(1);
  });

  it("no anunciada sin quién la autorizó no se guarda", async () => {
    expect(gateWalkInSchema.safeParse({ lotId: L1, kind: "visit", visitorName: "Ana" }).success).toBe(false);
    await expect(
      sql.exec(`insert into gate_visits (id, project_id, lot_id, kind, visitor_name, outcome, recorded_by)
        values (uuid(), '${P1}', '${L1}', 'visit', 'Ana', 'entered', '${PORTERO}')`),
    ).rejects.toThrow(/gate_visits_authorizer/);
    await walkIn({ authorizedBy: "administration" });
    expect(await one(`select authorized_by from gate_visits`)).toEqual([{ authorized_by: "administration" }]);
  });

  it("no se permitió el ingreso: con motivo, de un anuncio o de alguien no anunciado", async () => {
    const { id } = await announce();
    await recordDenial(db, staff("portero"), gateDenialSchema.parse({ announcementId: id, reason: "El residente no contestó" }), at(D));
    await recordDenial(db, staff("portero"), gateDenialSchema.parse({ lotId: L2, kind: "service", visitorName: "Técnico", reason: "Sin autorización" }), at(D));
    expect(gateDenialSchema.safeParse({ lotId: L2, kind: "service", visitorName: "Técnico", reason: " " }).success).toBe(false);
    const visits = await one<{ outcome: string; inside_marker: number | null }>(`select outcome, inside_marker from gate_visits`);
    expect(visits).toEqual([
      { outcome: "denied", inside_marker: null },
      { outcome: "denied", inside_marker: null },
    ]);
    const [denied] = await one<{ id: string }>(`select id from gate_visits limit 1`);
    await expect(recordExit(db, staff("portero"), denied!.id, at(D, "11:00"))).rejects.toThrow("no se le permitió");
    await expect(
      sql.exec(`insert into gate_visits (id, project_id, lot_id, kind, visitor_name, outcome, recorded_by)
        values (uuid(), '${P1}', '${L1}', 'visit', 'Ana', 'denied', '${PORTERO}')`),
    ).rejects.toThrow(/gate_visits_denied/);
  });

  it("un registro no se edita ni se borra: se anula con un motivo, una vez", async () => {
    const { id } = await walkIn();
    await expect(sql.exec(`update gate_visits set visitor_name = 'Otro' where id = '${id}'`)).rejects.toThrow(/gate_visits/);
    await expect(sql.exec(`update gate_visits set lot_id = '${L2}' where id = '${id}'`)).rejects.toThrow(/gate_visits/);
    await expect(sql.exec(`delete from gate_visits where id = '${id}'`)).rejects.toThrow(/no se borran/);
    await voidVisit(db, staff("portero"), id, "Lote equivocado", at(D, "10:10"));
    await expect(voidVisit(db, staff("portero"), id, "Otra vez", at(D, "10:20"))).rejects.toThrow("ya está anulada");
    await expect(recordExit(db, staff("portero"), id, at(D, "10:30"))).rejects.toThrow("anulada");
    expect((await getGateBoard(db, staff("portero"), undefined, at(D))).inside).toEqual([]);
  });
});

describe("paquetes", () => {
  it("se reciben para un lote con residente; se entregan o se devuelven una sola vez", async () => {
    await expect(receivePackage(db, staff("portero"), { lotId: L2, description: "Caja", carrier: null }, at(D))).rejects.toThrow("no tiene residente");
    const delivered = await receivePackage(db, staff("portero"), { lotId: L1, description: "Caja mediana", carrier: "Servientrega" }, at(D));
    const returned = await receivePackage(db, staff("portero"), { lotId: L1, description: "Sobre", carrier: null }, at(D));
    expect(await countResidentPendingPackages(db, laura())).toBe(2);
    await deliverPackage(db, staff("portero"), delivered.id, "Laura Gómez", at(D, "12:00"));
    await returnPackage(db, staff("portero"), returned.id, "Dirección errada", at(D, "12:00"));
    expect(await countResidentPendingPackages(db, laura())).toBe(0);
    await expect(deliverPackage(db, staff("portero"), delivered.id, "Otra", at(D, "13:00"))).rejects.toThrow("ya se entregó");
    await expect(returnPackage(db, staff("portero"), delivered.id, "x", at(D, "13:00"))).rejects.toThrow("ya se entregó");
    await expect(deliverPackage(db, staff("portero"), returned.id, "Laura", at(D, "13:00"))).rejects.toThrow("ya se entregó");
  });

  it("cada cambio prohibido lo rechaza la base", async () => {
    const { id } = await receivePackage(db, staff("portero"), { lotId: L1, description: "Caja", carrier: null }, at(D));
    await expect(sql.exec(`update gate_packages set description = 'Otra' where id = '${id}'`)).rejects.toThrow(/gate_packages/);
    await expect(sql.exec(`update gate_packages set lot_id = '${L2}' where id = '${id}'`)).rejects.toThrow(/gate_packages/);
    await expect(sql.exec(`delete from gate_packages where id = '${id}'`)).rejects.toThrow(/no se borran/);
    // Entregado sin quién lo recibe: el check lo impide.
    await expect(
      sql.exec(`update gate_packages set status = 'delivered', closed_at = '2027-01-10 18:00:00', closed_by = '${PORTERO}' where id = '${id}'`),
    ).rejects.toThrow(/gate_packages_recipient/);
    await deliverPackage(db, staff("portero"), id, "Laura", at(D, "12:00"));
    await expect(sql.exec(`update gate_packages set status = 'pending', closed_at = null, closed_by = null, recipient_name = null where id = '${id}'`)).rejects.toThrow(
      /gate_packages/,
    );
    await expect(sql.exec(`update gate_packages set status = 'returned', recipient_name = null, return_reason = 'x' where id = '${id}'`)).rejects.toThrow(
      /gate_packages/,
    );
    await expect(sql.exec(`update gate_packages set recipient_name = 'Otro' where id = '${id}'`)).rejects.toThrow(/gate_packages/);
  });
});

describe("el residente en el portal", () => {
  it("no ve nada de otro lote ni lo anterior a su llegada", async () => {
    // Antes de que Pedro llegue a L1: una visita y un paquete de Laura.
    await walkIn({}, at(D, "09:00"));
    await receivePackage(db, staff("portero"), { lotId: L1, description: "Caja de Laura", carrier: null }, at(D, "09:00"));
    await sql.exec(`update residents set phone = '+573009998877' where id = '${R2}'`);
    await sql.exec(`delete from lot_residents where lot_id = '${L1}';
      insert into lot_residents (project_id, lot_id, resident_id, relation, created_at) values ('${P1}', '${L1}', '${R2}', 'owner', '2027-01-10 15:00:00')`);
    // Lo de otro lote (L2) tampoco.
    await walkIn({ lotId: L2, visitorName: "Visita de L2" }, at(D, "11:00"));
    const after = await walkIn({ visitorName: "Visita de Pedro" }, at(D, "11:00"));
    const view = await getResidentGateView(db, pedro(), at(D, "12:00"));
    expect(view.visits.map((v) => v.id)).toEqual([after.id]);
    expect(view.packages).toEqual([]);
    expect(await countResidentPendingPackages(db, pedro())).toBe(0);
    // Laura ya no ve nada de L1.
    expect(await getResidentGateView(db, laura(), at(D, "12:00"))).toEqual({ announcements: [], visits: [], packages: [] });
    expect(JSON.stringify(view)).not.toContain("Visita de L2");
  });

  it("cancela solo sus anuncios", async () => {
    const { id } = await announce();
    await expect(cancelGateAnnouncement(db, pedro(), id, at(D))).rejects.toThrow();
    await expect(cancelGateAnnouncement(db, residentSession({ projectId: P2, lotId: L3 }), id, at(D))).rejects.toThrow();
    expect(await one(`select status from gate_announcements`)).toEqual([{ status: "active" }]);
  });
});

describe("datos personales y permisos", () => {
  it("el teléfono solo va a quien registra y solo con el lote de lo de hoy o de la búsqueda; nunca correo, cédula ni saldo", async () => {
    await announce();
    await walkIn();
    await receivePackage(db, staff("portero"), { lotId: L1, description: "Caja", carrier: null }, at(D));
    const board = await getGateBoard(db, staff("portero"), undefined, at(D));
    expect(board.today[0]?.contact).toEqual({ name: "Laura Gómez", phone: PHONE });
    expect(board.inside[0]?.contact?.phone).toBe(PHONE);
    expect(board.packages[0]?.contact?.phone).toBe(PHONE);
    const search = await getGateBoard(db, staff("portero"), "4-12", at(D));
    expect(search.lot).toEqual({ lot: { id: L1, blockNumber: "4", lotNumber: "12" }, contact: { name: "Laura Gómez", phone: PHONE } });
    const json = JSON.stringify([board, search]);
    for (const secret of ["laura@correo.test", "4050", "a".repeat(64), "348000"]) expect(json).not.toContain(secret);

    // Consejo lee sin teléfono; el historial nunca lo lleva.
    const council = JSON.stringify(await getGateBoard(db, staff("consejo"), "4-12", at(D)));
    expect(council).not.toContain(PHONE);
    expect(council).toContain("Laura Gómez");
    const history = await getGateHistory(db, staff("admin"), { view: "visitas", page: 1 }, at(D));
    expect(JSON.stringify(history)).not.toContain(PHONE);
    expect(JSON.stringify(await getGateHistory(db, staff("admin"), { view: "paquetes", page: 1 }, at(D)))).not.toContain(PHONE);
  });

  it("buscar por nombre filtra lo de hoy; un lote inexistente no revela nada", async () => {
    await announce({ visitorName: "Carlos Pérez" });
    await walkIn({ visitorName: "Domicilio Rappi" });
    const byName = await getGateBoard(db, staff("portero"), "carlos", at(D));
    expect(byName.today.map((a) => a.visitorName)).toEqual(["Carlos Pérez"]);
    expect(byName.inside).toEqual([]);
    expect(await getGateBoard(db, staff("portero"), "9-99", at(D))).toMatchObject({ lotNotFound: true, lot: null, today: [] });
  });

  it("permisos: contador no entra; consejo solo lee; superadmin y admin registran", async () => {
    await expect(getGateBoard(db, staff("contador"), undefined, at(D))).rejects.toThrow(ForbiddenError);
    await expect(getGateHistory(db, staff("contador"), { view: "visitas", page: 1 }, at(D))).rejects.toThrow(ForbiddenError);
    await expect(walkIn({}, at(D), staff("consejo"))).rejects.toThrow(ForbiddenError);
    await expect(receivePackage(db, staff("consejo"), { lotId: L1, description: "Caja", carrier: null }, at(D))).rejects.toThrow(ForbiddenError);
    await expect(walkIn({}, at(D), staff("contador"))).rejects.toThrow(ForbiddenError);
    await walkIn({}, at(D), staff("admin"));
    await walkIn({}, at(D), staff("superadmin"));
    await expect(createGateAnnouncement(db, staff("admin") as never, gateAnnouncementSchema.parse({ kind: "visit", visitorName: "x", startsOn: D }), at(D))).rejects.toThrow(
      ForbiddenError,
    );
  });

  it("aislamiento entre proyectos: el lote, el anuncio y la visita se comprueban contra el proyecto de la sesión", async () => {
    const { id: announcementId } = await announce();
    const { id: visitId } = await walkIn();
    const { id: packageId } = await receivePackage(db, staff("portero"), { lotId: L1, description: "Caja", carrier: null }, at(D));
    const other = staff("portero", P2);
    await expect(walkIn({ lotId: L1 }, at(D), other)).rejects.toThrow("El lote no existe");
    await expect(walkIn({ lotId: L3 }, at(D), staff("portero"))).rejects.toThrow("El lote no existe");
    await expect(recordAnnouncedEntry(db, other, announcementId, at(D))).rejects.toThrow("no existe");
    await expect(recordExit(db, other, visitId, at(D, "11:00"))).rejects.toThrow("no existe");
    await expect(voidVisit(db, other, visitId, "x", at(D, "11:00"))).rejects.toThrow("no existe");
    await expect(deliverPackage(db, other, packageId, "x", at(D, "11:00"))).rejects.toThrow("no existe");
    const board = await getGateBoard(db, other, undefined, at(D));
    expect(board).toMatchObject({ today: [], inside: [], packages: [] });
    expect(JSON.stringify(await getGateBoard(db, other, "4-12", at(D)))).not.toContain(PHONE);
    expect((await getGateHistory(db, { ...staff("admin"), projectId: P2 }, { view: "visitas", page: 1 }, at(D))).total).toBe(0);
  });

  it("historial: el portero ve solo los últimos 7 días; admin y consejo, todo; filtros por lote y tipo", async () => {
    await walkIn({ visitorName: "Hace 10 días" }, at("2026-12-31"));
    await walkIn({ visitorName: "Hace 6 días", kind: "service" }, at("2027-01-04"));
    await walkIn({ visitorName: "Hoy en L2", lotId: L2 }, at(D));
    const names = (h: Awaited<ReturnType<typeof getGateHistory>>) => (h.view === "visitas" ? h.rows.map((r) => r.visitorName) : []);
    const mine = await getGateHistory(db, staff("portero"), { view: "visitas", from: "2026-01-01", page: 1 }, at(D));
    expect(names(mine)).toEqual(["Hoy en L2", "Hace 6 días"]);
    expect(mine.limitedFrom).toBe("2027-01-04");
    expect(names(await getGateHistory(db, staff("consejo"), { view: "visitas", page: 1 }, at(D)))).toHaveLength(3);
    expect(names(await getGateHistory(db, staff("admin"), { view: "visitas", lot: "4-13", page: 1 }, at(D)))).toEqual(["Hoy en L2"]);
    expect(names(await getGateHistory(db, staff("admin"), { view: "visitas", kind: "service", page: 1 }, at(D)))).toEqual(["Hace 6 días"]);
    expect(names(await getGateHistory(db, staff("admin"), { view: "visitas", from: "2027-01-04", to: "2027-01-04", page: 1 }, at(D)))).toEqual(["Hace 6 días"]);
  });

  it("audit_log de cada cambio, solo con identificadores, tipo y estados", async () => {
    const { id } = await announce({ visitorName: "Nombre Secreto", plate: "XYZ987" });
    const entry = await recordAnnouncedEntry(db, staff("portero"), id, at(D));
    await recordExit(db, staff("portero"), entry.id, at(D, "11:00"));
    await cancelGateAnnouncement(db, laura(), id, at(D, "12:00"));
    const walk = await walkIn({ visitorName: "Otro Secreto", plate: "QWE456" });
    await voidVisit(db, staff("portero"), walk.id, "Motivo secreto", at(D, "12:00"));
    await recordDenial(db, staff("portero"), gateDenialSchema.parse({ lotId: L1, kind: "visit", visitorName: "Rechazado Secreto", reason: "Razón secreta" }), at(D));
    const pkg = await receivePackage(db, staff("portero"), { lotId: L1, description: "Descripción secreta", carrier: "Empresa secreta" }, at(D));
    await deliverPackage(db, staff("portero"), pkg.id, "Recibe Secreto", at(D, "13:00"));
    const pkg2 = await receivePackage(db, staff("portero"), { lotId: L1, description: "Otra", carrier: null }, at(D));
    await returnPackage(db, staff("portero"), pkg2.id, "Devolución secreta", at(D, "13:00"));
    await purgeGateData(db, at("2027-06-01"), GATE_RETENTION_DAYS);

    const audit = await one<{ action: string; before: unknown; after: unknown }>(`select action, \`before\`, \`after\` from audit_log where entity_type like 'gate%' order by created_at`);
    expect(audit.map((a) => a.action).sort()).toEqual(
      [
        "gate_announcement.cancelled",
        "gate_announcement.created",
        "gate_package.delivered",
        "gate_package.received",
        "gate_package.received",
        "gate_package.returned",
        "gate_purge.done",
        "gate_visit.denied",
        "gate_visit.entered",
        "gate_visit.entered",
        "gate_visit.exited",
        "gate_visit.voided",
      ].sort(),
    );
    const json = JSON.stringify(audit);
    for (const secret of ["Secreto", "secreta", "XYZ987", "QWE456", PHONE, "Laura"]) expect(json).not.toContain(secret);
  });
});

describe("limpieza de los 90 días", () => {
  it("borra nombre, placa y textos de lo cerrado; no toca lo abierto; dos veces no cambia nada más", async () => {
    // Anuncio de un solo día: se cierra al terminar el 10/01 (Bogotá).
    const { id: announcementId } = await announce();
    const announced = await recordAnnouncedEntry(db, staff("portero"), announcementId, at(D));
    await recordExit(db, staff("portero"), announced.id, at(D, "11:00"));
    const inside = await walkIn({ visitorName: "Sigue adentro", plate: "ZZZ999" });
    const denied = await recordDenial(db, staff("portero"), gateDenialSchema.parse({ lotId: L1, kind: "visit", visitorName: "Rechazado", reason: "Motivo" }), at(D));
    const pending = await receivePackage(db, staff("portero"), { lotId: L1, description: "Sin entregar", carrier: "Empresa" }, at(D));
    const delivered = await receivePackage(db, staff("portero"), { lotId: L1, description: "Entregado", carrier: "Empresa" }, at(D));
    await deliverPackage(db, staff("portero"), delivered.id, "Laura", at(D, "12:00"));

    // Día 89 después del cierre: nada.
    expect(await purgeGateData(db, at("2027-04-09", "10:00"), GATE_RETENTION_DAYS)).toEqual({ announcements: 0, visits: 0, packages: 0 });
    // Día 91: lo cerrado.
    expect(await purgeGateData(db, at("2027-04-11", "13:00"), GATE_RETENTION_DAYS)).toEqual({ announcements: 1, visits: 2, packages: 1 });

    const visits = await one<Record<string, unknown>>(
      `select id, lot_id, kind, outcome, visitor_name, plate, denied_reason, exited_at is not null as exited, purged_at is not null as purged from gate_visits order by recorded_at, id`,
    );
    const byId = Object.fromEntries(visits.map((v) => [v.id, v]));
    expect(byId[announced.id]).toMatchObject({ lot_id: L1, kind: "visit", outcome: "entered", visitor_name: null, plate: null, exited: 1, purged: 1 });
    expect(byId[denied.id]).toMatchObject({ outcome: "denied", visitor_name: null, denied_reason: null, purged: 1 });
    expect(byId[inside.id]).toMatchObject({ visitor_name: "Sigue adentro", plate: "ZZZ999", purged: 0 });
    expect(await one(`select visitor_name, plate, status, starts_on is not null as dated from gate_announcements`)).toEqual([
      { visitor_name: null, plate: null, status: "active", dated: 1 },
    ]);
    const packages = Object.fromEntries(
      (await one<{ id: string; description: string | null; status: string }>(`select id, description, status from gate_packages`)).map((p) => [p.id, p]),
    );
    expect(packages[pending.id]).toMatchObject({ description: "Sin entregar", status: "pending" });
    expect(packages[delivered.id]).toMatchObject({ description: null, status: "delivered" });

    const auditBefore = await one(`select count(*) as n from audit_log`);
    expect(await purgeGateData(db, at("2027-04-12"), GATE_RETENTION_DAYS)).toEqual({ announcements: 0, visits: 0, packages: 0 });
    expect(await one(`select count(*) as n from audit_log`)).toEqual(auditBefore);
  });

  it("la depuración solo vacía esos campos, y después la fila no cambia", async () => {
    const { id } = await walkIn();
    await recordExit(db, staff("portero"), id, at(D, "11:00"));
    await expect(sql.exec(`update gate_visits set purged_at = utc_timestamp(3), visitor_name = 'Otro', plate = null where id = '${id}'`)).rejects.toThrow(/gate_visits/);
    await expect(sql.exec(`update gate_visits set purged_at = utc_timestamp(3), visitor_name = null, plate = null, kind = 'service' where id = '${id}'`)).rejects.toThrow(
      /gate_visits/,
    );
    // Una visita adentro no se depura.
    const { id: open } = await walkIn();
    await expect(sql.exec(`update gate_visits set purged_at = utc_timestamp(3), visitor_name = null, plate = null where id = '${open}'`)).rejects.toThrow(/gate_visits_purged/);
    // Un paquete por entregar tampoco.
    const pkg = await receivePackage(db, staff("portero"), { lotId: L1, description: "Caja", carrier: null }, at(D));
    await expect(sql.exec(`update gate_packages set purged_at = utc_timestamp(3), description = null where id = '${pkg.id}'`)).rejects.toThrow(/gate_packages/);

    await purgeGateData(db, at("2027-06-01"), GATE_RETENTION_DAYS);
    await expect(sql.exec(`update gate_visits set void_reason = 'x', voided_at = utc_timestamp(3), voided_by = '${PORTERO}' where id = '${id}'`)).rejects.toThrow(/depurada/);
  });

  it("con la sección bloqueada, la tarea termina sin leer ni escribir", async () => {
    const step: JobStep = { run: (_id, fn) => fn(), sleep: async () => undefined };
    const purge = vi.fn();
    expect(await sweepGateData(step, { isOpen: () => false, purge })).toEqual({ status: "section_closed" });
    expect(purge).not.toHaveBeenCalled();
    expect(await sweepGateData(step, { isOpen: () => true, purge: (now) => purgeGateData(db, now, GATE_RETENTION_DAYS) })).toEqual({
      status: "done",
      announcements: 0,
      visits: 0,
      packages: 0,
    });
  });
});
