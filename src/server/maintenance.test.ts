import { beforeEach, describe, expect, it } from "vitest";

import { MAINTENANCE_STATUSES, type MaintenanceStatus } from "@/config/maintenance";
import { maintenanceFinishSchema, maintenanceOrderSchema, maintenancePlanSchema } from "@/lib/validation/maintenance";
import { GPS_SENTINEL, jpegWithGps, SAMPLE_JPEG } from "@/test/jpeg";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { ADMIN, L3, NOW, P1, P2, residentSession, seedPaymentsFixture } from "@/test/payments-fixture";

import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { UserError } from "./errors";
import {
  addMaintenanceNote,
  archiveMaintenancePlan,
  cancelMaintenanceOrder,
  createMaintenanceOrder,
  createMaintenancePlan,
  finishMaintenanceOrder,
  getMaintenanceOrder,
  getMaintenanceSummary,
  isMaintenanceOverdue,
  listMaintenanceOrders,
  listMaintenancePlans,
  listPqrOrders,
  type MaintenanceEvent,
  maintenancePhoto,
  nextMaintenanceStatus,
  pauseMaintenancePlan,
  resumeMaintenancePlan,
  startMaintenanceOrder,
  updateMaintenanceOrder,
  updateMaintenancePlan,
} from "./maintenance";
import { createResidentPqr, getResidentPqr, listResidentPqrs } from "./pqr";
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

const TITLE = "Cambiar bombillo del sendero";
const DESCRIPTION = "El bombillo del poste 3\nestá fundido.";
const LOCATION = "Sendero norte";
const ASSIGNEE = "Eléctricos Ruiz";
const NOTE = "Se pidió el repuesto al proveedor.";
const WORK = "Se cambió el bombillo y se probó.";
const REASON = "Ya lo arregló la empresa de energía.";

const input = (over: Partial<ReturnType<typeof maintenanceOrderSchema.parse>> = {}) =>
  maintenanceOrderSchema.parse({ title: TITLE, description: DESCRIPTION, location: LOCATION, priority: "high", assignee: ASSIGNEE, dueOn: "2026-12-20", ...over });

const create = (over: Parameters<typeof input>[0] = {}, photos: Buffer[] = [], session = staff()) =>
  createMaintenanceOrder(db, session, input(over), photos, { now: NOW });

const finishInput = { workDone: WORK, doneOn: "2026-12-18" };

const P2_RESIDENT = "30000000-0000-4000-8000-000000000006";

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  await sql.exec(`
    insert into residents (id, project_id, full_name, document_hash, document_last4) values
      ('${P2_RESIDENT}', '${P2}', 'Marta Díaz', '${"e".repeat(64)}', '3434');
    insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P2}', '${L3}', '${P2_RESIDENT}', 'owner');
  `);
});

describe("cambios de estado (función pura)", () => {
  const allowed: [MaintenanceStatus, MaintenanceEvent, MaintenanceStatus][] = [
    ["pending", "start", "in_progress"],
    ["pending", "finish", "done"],
    ["pending", "cancel", "cancelled"],
    ["in_progress", "finish", "done"],
    ["in_progress", "cancel", "cancelled"],
    ["pending", "edit", "pending"],
    ["in_progress", "note", "in_progress"],
  ];
  it.each(allowed)("%s + %s → %s", (from, event, to) => {
    expect(nextMaintenanceStatus(from, event)).toBe(to);
  });

  it("en curso no vuelve a empezar; una cerrada no admite nada", () => {
    expect(() => nextMaintenanceStatus("in_progress", "start")).toThrow(UserError);
    for (const status of ["done", "cancelled"] as const) {
      for (const event of ["start", "finish", "cancel", "edit", "note"] as const) {
        expect(() => nextMaintenanceStatus(status, event), `${status} ${event}`).toThrow(UserError);
      }
    }
  });

  it("atrasada: abierta y con la fecha prevista pasada; no es un estado", () => {
    expect(MAINTENANCE_STATUSES).not.toContain("overdue");
    expect(isMaintenanceOverdue({ status: "pending", dueOn: "2026-12-17" }, "2026-12-18")).toBe(true);
    expect(isMaintenanceOverdue({ status: "in_progress", dueOn: "2026-12-18" }, "2026-12-18")).toBe(false);
    expect(isMaintenanceOverdue({ status: "done", dueOn: "2026-12-01" }, "2026-12-18")).toBe(false);
    expect(isMaintenanceOverdue({ status: "pending", dueOn: null }, "2026-12-18")).toBe(false);
  });
});

describe("órdenes de trabajo", () => {
  it("crea una correctiva numerada por proyecto, con su autor", async () => {
    const first = await create();
    const second = await create();
    const other = await create({}, [], staff("admin", { projectId: P2 }));
    expect([first.number, second.number, other.number]).toEqual([1, 2, 1]);
    const order = await getMaintenanceOrder(db, staff(), first.id, "2026-12-18", { withPqr: true });
    expect(order).toMatchObject({ origin: "corrective", status: "pending", title: TITLE, createdByName: "Admin", planId: null, pqr: null });
  });

  it("dos creaciones a la vez no repiten número ni dejan huecos", async () => {
    const created = await Promise.all(Array.from({ length: 4 }, () => create()));
    expect(created.map((c) => c.number).sort()).toEqual([1, 2, 3, 4]);
  });

  it("empieza, anota y termina; terminada no cambia ni se reabre", async () => {
    const { id } = await create();
    await startMaintenanceOrder(db, staff(), id, NOW);
    await expect(startMaintenanceOrder(db, staff(), id, NOW)).rejects.toThrow("Solo una orden pendiente");
    await addMaintenanceNote(db, staff(), id, NOTE, NOW);
    await finishMaintenanceOrder(db, staff(), id, finishInput, [], NOW);
    const order = await getMaintenanceOrder(db, staff(), id, "2026-12-18", { withPqr: false });
    expect(order).toMatchObject({ status: "done", workDone: WORK, doneOn: "2026-12-18", closedByName: "Admin" });
    expect(order?.notes.map((n) => n.body)).toEqual([NOTE]);

    await expect(updateMaintenanceOrder(db, staff(), id, input({ title: "Otro" }), NOW)).rejects.toThrow(UserError);
    await expect(addMaintenanceNote(db, staff(), id, NOTE, NOW)).rejects.toThrow(UserError);
    await expect(cancelMaintenanceOrder(db, staff(), id, REASON, NOW)).rejects.toThrow(UserError);
    // La base también lo impide.
    await expect(sql.exec(`update maintenance_orders set title = 'x' where id = '${id}'`)).rejects.toThrow(/no cambia/);
    await expect(sql.exec(`update maintenance_orders set status = 'pending', closed_at = null, closed_by = null, work_done = null, done_on = null where id = '${id}'`)).rejects.toThrow(/no cambia/);
    await expect(sql.exec(`insert into maintenance_notes (id, project_id, order_id, body, created_by) values (uuid(), '${P1}', '${id}', 'x', '${ADMIN}')`)).rejects.toThrow(/orden abierta/);
  });

  it("terminar exige qué se hizo y una fecha no futura (en Bogotá)", async () => {
    const { id } = await create();
    expect(maintenanceFinishSchema.safeParse({ workDone: "  ", doneOn: "2026-12-18" }).success).toBe(false);
    expect(maintenanceFinishSchema.safeParse({ workDone: WORK, doneOn: "2026-02-30" }).success).toBe(false);
    // 18/12 a las 11:59 p. m. en Bogotá (ya 19/12 en UTC): el 19 aún es futuro.
    const lateNight = new Date("2026-12-19T04:59:00Z");
    await expect(finishMaintenanceOrder(db, staff(), id, { workDone: WORK, doneOn: "2026-12-19" }, [], lateNight)).rejects.toThrow("no puede ser futura");
    await finishMaintenanceOrder(db, staff(), id, { workDone: WORK, doneOn: "2026-12-18" }, [], lateNight);
    // Sin «qué se hizo» la base tampoco acepta una terminada.
    const other = await create();
    await expect(
      sql.exec(`update maintenance_orders set status = 'done', closed_at = now(), closed_by = '${ADMIN}', done_on = '2026-12-18' where id = '${other.id}'`),
    ).rejects.toThrow(/maintenance_orders_done_consistent/);
  });

  it("cancelar exige motivo y queda cerrada", async () => {
    const { id } = await create();
    await startMaintenanceOrder(db, staff(), id, NOW);
    await cancelMaintenanceOrder(db, staff(), id, REASON, NOW);
    expect(await getMaintenanceOrder(db, staff(), id, "2026-12-18", { withPqr: false })).toMatchObject({ status: "cancelled", cancelReason: REASON });
    await expect(finishMaintenanceOrder(db, staff(), id, finishInput, [], NOW)).rejects.toThrow(UserError);
    const other = await create();
    await expect(
      sql.exec(`update maintenance_orders set status = 'cancelled', closed_at = now(), closed_by = '${ADMIN}' where id = '${other.id}'`),
    ).rejects.toThrow(/maintenance_orders_cancel_consistent/);
  });

  it("se edita abierta; número, origen y autor no cambian; nada se borra", async () => {
    const { id } = await create();
    await updateMaintenanceOrder(db, staff(), id, input({ title: "Nuevo título", priority: "low", assignee: null, dueOn: null }), NOW);
    expect(await getMaintenanceOrder(db, staff(), id, "2026-12-18", { withPqr: false })).toMatchObject({
      title: "Nuevo título",
      priority: "low",
      assignee: null,
      dueOn: null,
    });
    await expect(sql.exec(`update maintenance_orders set number = 99 where id = '${id}'`)).rejects.toThrow(/no cambian/);
    await expect(sql.exec(`update maintenance_orders set created_by = null, origin = 'preventive' where id = '${id}'`)).rejects.toThrow();
    await expect(sql.exec(`delete from maintenance_orders where id = '${id}'`)).rejects.toThrow(/no se borran/);
    await addMaintenanceNote(db, staff(), id, NOTE, NOW);
    await expect(sql.exec(`update maintenance_notes set body = 'x'`)).rejects.toThrow(/no se editan/);
    await expect(sql.exec(`delete from maintenance_notes`)).rejects.toThrow(/no se borran/);
  });

  it("la lista pone primero las atrasadas, luego las abiertas por fecha y prioridad y al final las cerradas", async () => {
    const closed = await create({ title: "Cerrada", dueOn: "2026-12-01" });
    await finishMaintenanceOrder(db, staff(), closed.id, finishInput, [], NOW);
    await create({ title: "Sin fecha", dueOn: null });
    await create({ title: "Futura baja", dueOn: "2026-12-25", priority: "low" });
    await create({ title: "Futura alta", dueOn: "2026-12-25", priority: "high" });
    await create({ title: "Atrasada", dueOn: "2026-12-10" });
    await create({ title: "Próxima", dueOn: "2026-12-19" });
    const base = { status: undefined, priority: undefined, origin: undefined, overdue: false, q: undefined, page: 1 };
    const list = await listMaintenanceOrders(db, staff(), base, "2026-12-18");
    expect(list.rows.map((r) => r.title)).toEqual(["Atrasada", "Próxima", "Futura alta", "Futura baja", "Sin fecha", "Cerrada"]);
    expect(list.rows[0]?.overdue).toBe(true);
    expect((await listMaintenanceOrders(db, staff(), { ...base, overdue: true }, "2026-12-18")).rows.map((r) => r.title)).toEqual(["Atrasada"]);
    expect((await listMaintenanceOrders(db, staff(), { ...base, status: "done" }, "2026-12-18")).total).toBe(1);
    expect((await listMaintenanceOrders(db, staff(), { ...base, priority: "low" }, "2026-12-18")).total).toBe(1);
    expect((await listMaintenanceOrders(db, staff(), { ...base, origin: "preventive" }, "2026-12-18")).total).toBe(0);
    expect((await listMaintenanceOrders(db, staff(), { ...base, q: "OT-1" }, "2026-12-18")).rows.map((r) => r.title)).toEqual(["Cerrada"]);
    expect((await listMaintenanceOrders(db, staff(), { ...base, q: "futura" }, "2026-12-18")).total).toBe(2);
    expect((await listMaintenanceOrders(db, staff(), { ...base, q: "100%" }, "2026-12-18")).total).toBe(0);
    expect(await getMaintenanceSummary(db, staff(), "2026-12-18")).toEqual({ open: 5, overdue: 1 });
  });
});

describe("fotos", () => {
  it("hasta 3 de antes al crearla y hasta 3 de después al terminarla, sin metadatos", async () => {
    const { id } = await create({}, [jpegWithGps(), SAMPLE_JPEG, SAMPLE_JPEG]);
    await finishMaintenanceOrder(db, staff(), id, finishInput, [SAMPLE_JPEG, SAMPLE_JPEG, SAMPLE_JPEG], NOW);
    const order = await getMaintenanceOrder(db, staff(), id, "2026-12-18", { withPqr: false });
    expect(order?.photos.map((p) => `${p.stage}-${p.position}`)).toEqual(["before-1", "before-2", "before-3", "after-1", "after-2", "after-3"]);
    const first = order?.photos[0];
    const jpeg = first ? await maintenancePhoto(db, staff(), id, first.id) : null;
    expect(jpeg?.includes(GPS_SENTINEL)).toBe(false);
    // Cerrada: la base ya no acepta fotos ni deja editarlas o borrarlas.
    await expect(sql.exec(`update maintenance_photos set position = 1`)).rejects.toThrow(/no se editan/);
    await expect(sql.exec(`delete from maintenance_photos`)).rejects.toThrow(/no se borran/);
  });

  it("rechaza una cuarta foto en cada etapa y un archivo falso, sin crear nada", async () => {
    await expect(create({}, [SAMPLE_JPEG, SAMPLE_JPEG, SAMPLE_JPEG, SAMPLE_JPEG])).rejects.toThrow("máximo 3 fotos");
    await expect(create({}, [Buffer.from("<svg onload=alert(1)>")])).rejects.toThrow("JPEG válida");
    expect(await rows("select id from maintenance_orders")).toHaveLength(0);
    const { id } = await create();
    await expect(finishMaintenanceOrder(db, staff(), id, finishInput, [SAMPLE_JPEG, SAMPLE_JPEG, SAMPLE_JPEG, SAMPLE_JPEG], NOW)).rejects.toThrow("máximo 3 fotos");
    await expect(finishMaintenanceOrder(db, staff(), id, finishInput, [Buffer.from("GIF89a")], NOW)).rejects.toThrow("JPEG válida");
    expect((await getMaintenanceOrder(db, staff(), id, "2026-12-18", { withPqr: false }))?.status).toBe("pending");
  });

  it("la foto de otro proyecto no se encuentra", async () => {
    const { id } = await create({}, [SAMPLE_JPEG]);
    const [photo] = await rows<{ id: string }>("select id from maintenance_photos");
    expect(await maintenancePhoto(db, staff(), id, photo!.id)).not.toBeNull();
    expect(await maintenancePhoto(db, staff("admin", { projectId: P2 }), id, photo!.id)).toBeNull();
    expect(await maintenancePhoto(db, staff(), id, "no-es-uuid")).toBeNull();
  });
});

describe("vínculo con PQR", () => {
  const pqrOf = async (session = residentSession()) =>
    createResidentPqr(db, session, { type: "complaint", subject: "Poste sin luz", description: "El poste 3 no prende." }, [], NOW);
  const p2Resident = () =>
    residentSession({ residentId: P2_RESIDENT, lotId: L3, projectId: P2, projectName: "Proyecto B", sessionId: "50000000-0000-4000-8000-000000000006" });

  it("acepta una PQR del mismo proyecto, sin cambiarla, y la PQR muestra sus órdenes en el panel", async () => {
    const pqr = await pqrOf();
    const { id } = await createMaintenanceOrder(db, staff(), input(), [], { pqrId: pqr.id, now: NOW });
    expect((await getMaintenanceOrder(db, staff(), id, "2026-12-18", { withPqr: true }))?.pqr).toEqual({ id: pqr.id, number: pqr.number });
    // Sin la sección PQR abierta, quien llama no pide el vínculo y no aparece.
    expect((await getMaintenanceOrder(db, staff(), id, "2026-12-18", { withPqr: false }))?.pqr).toBeNull();
    expect(await listPqrOrders(db, staff(), pqr.id)).toEqual([{ id, number: 1, title: TITLE, status: "pending" }]);
    const [request] = await rows<{ status: string }>(`select status from pqr_requests where id = '${pqr.id}'`);
    expect(request?.status).toBe("received");
  });

  it("rechaza una PQR de otro proyecto", async () => {
    const foreign = await pqrOf(p2Resident());
    await expect(createMaintenanceOrder(db, staff(), input(), [], { pqrId: foreign.id, now: NOW })).rejects.toThrow("La PQR no existe.");
    await expect(createMaintenanceOrder(db, staff(), input(), [], { pqrId: "x", now: NOW })).rejects.toThrow("La PQR no existe.");
    expect(await rows("select id from maintenance_orders")).toHaveLength(0);
    // La base tampoco acepta el cruce de proyectos.
    await expect(
      sql.exec(
        `insert into maintenance_orders (id, project_id, number, origin, pqr_id, title, description, location, priority, created_by)
         values (uuid(), '${P1}', 1, 'corrective', '${foreign.id}', 't', 'd', 'l', 'low', '${ADMIN}')`,
      ),
    ).rejects.toThrow(/foreign key/i);
  });

  it("el portal no recibe ningún dato de la orden", async () => {
    const pqr = await pqrOf();
    await createMaintenanceOrder(db, staff(), input(), [SAMPLE_JPEG], { pqrId: pqr.id, now: NOW });
    const seen = JSON.stringify([await getResidentPqr(db, residentSession(), pqr.id), await listResidentPqrs(db, residentSession())]);
    for (const text of [TITLE, DESCRIPTION, LOCATION, ASSIGNEE, "OT-", "maintenance"]) expect(seen).not.toContain(text);
  });
});

describe("planes", () => {
  const plan = (over: Record<string, unknown> = {}) =>
    maintenancePlanSchema.parse({
      title: "Revisar bombas",
      description: "Revisión del cuarto de bombas.",
      location: "Cuarto de bombas",
      priority: "medium",
      assignee: "",
      startOn: "2026-10-31",
      every: 1,
      unit: "month",
      leadDays: 3,
      ...over,
    });

  it("la antelación debe ser menor que la frecuencia", () => {
    expect(maintenancePlanSchema.safeParse({ ...plan(), every: 1, unit: "week", leadDays: 7 }).success).toBe(false);
    expect(maintenancePlanSchema.safeParse({ ...plan(), every: 1, unit: "month", leadDays: 28 }).success).toBe(false);
    expect(maintenancePlanSchema.safeParse({ ...plan(), every: 61 }).success).toBe(false);
    expect(maintenancePlanSchema.safeParse({ ...plan(), leadDays: 31, every: 3 }).success).toBe(false);
  });

  it("al crearlo la primera fecha pendiente es la primera desde hoy; una primera fecha pasada no crea atrasadas", async () => {
    const { nextOn } = await createMaintenancePlan(db, staff(), plan(), NOW);
    // 31/10, cada mes: hoy es 18/12 → 31/12.
    expect(nextOn).toBe("2026-12-31");
  });

  it("se pausa, se reanuda con la próxima fecha futura y se archiva; archivado no cambia ni se borra", async () => {
    const { id } = await createMaintenancePlan(db, staff(), plan({ startOn: "2026-12-20" }), NOW);
    await pauseMaintenancePlan(db, staff(), id, NOW);
    await expect(pauseMaintenancePlan(db, staff(), id, NOW)).rejects.toThrow("Solo se pausa");
    await resumeMaintenancePlan(db, staff(), id, new Date("2027-02-25T15:00:00Z"));
    const [resumed] = await listMaintenancePlans(db, staff());
    expect(resumed).toMatchObject({ status: "active", nextOn: "2027-03-20" });
    await archiveMaintenancePlan(db, staff(), id, NOW);
    await expect(updateMaintenancePlan(db, staff(), id, plan(), NOW)).rejects.toThrow("archivado");
    await expect(resumeMaintenancePlan(db, staff(), id, NOW)).rejects.toThrow("archivado");
    await expect(sql.exec(`update maintenance_plans set status = 'active' where id = '${id}'`)).rejects.toThrow(/archivado no cambia/);
    await expect(sql.exec(`delete from maintenance_plans where id = '${id}'`)).rejects.toThrow(/no se borran/);
  });

  it("al cambiar el calendario la próxima fecha sale del calendario nuevo; sin cambiarlo se conserva", async () => {
    const { id } = await createMaintenancePlan(db, staff(), plan({ startOn: "2026-12-20" }), NOW);
    expect((await updateMaintenancePlan(db, staff(), id, plan({ startOn: "2026-12-20", title: "Otro" }), NOW)).nextOn).toBe("2026-12-20");
    expect((await updateMaintenancePlan(db, staff(), id, plan({ startOn: "2026-12-01", every: 2, unit: "week", leadDays: 0 }), NOW)).nextOn).toBe(
      "2026-12-29",
    );
  });
});

describe("permisos, aislamiento y audit_log", () => {
  it("consejo y contador solo leen", async () => {
    const { id } = await create();
    for (const role of ["consejo", "contador"] as const) {
      await expect(create({}, [], staff(role))).rejects.toThrow(ForbiddenError);
      await expect(startMaintenanceOrder(db, staff(role), id, NOW)).rejects.toThrow(ForbiddenError);
      await expect(addMaintenanceNote(db, staff(role), id, NOTE, NOW)).rejects.toThrow(ForbiddenError);
      await expect(createMaintenancePlan(db, staff(role), maintenancePlanSchema.parse({
        title: "t", description: "d", location: "l", priority: "low", startOn: "2026-12-20", every: 1, unit: "week", leadDays: 0,
      }), NOW)).rejects.toThrow(ForbiddenError);
      expect(await getMaintenanceOrder(db, staff(role), id, "2026-12-18", { withPqr: false })).not.toBeNull();
    }
    await create({}, [], staff("superadmin"));
  });

  it("otro proyecto no ve ni cambia las órdenes", async () => {
    const { id } = await create();
    const p2 = staff("admin", { projectId: P2 });
    expect(await getMaintenanceOrder(db, p2, id, "2026-12-18", { withPqr: true })).toBeNull();
    expect((await listMaintenanceOrders(db, p2, { status: undefined, priority: undefined, origin: undefined, overdue: false, q: undefined, page: 1 }, "2026-12-18")).total).toBe(0);
    await expect(startMaintenanceOrder(db, p2, id, NOW)).rejects.toThrow("no existe");
    await expect(addMaintenanceNote(db, p2, id, NOTE, NOW)).rejects.toThrow("no existe");
    expect(await getMaintenanceSummary(db, p2, "2026-12-18")).toEqual({ open: 0, overdue: 0 });
  });

  it("registra cada cambio sin títulos, textos, lugar ni encargado", async () => {
    const { id } = await create({}, [SAMPLE_JPEG]);
    await updateMaintenanceOrder(db, staff(), id, input({ title: "Título nuevo" }), NOW);
    await startMaintenanceOrder(db, staff(), id, NOW);
    await addMaintenanceNote(db, staff(), id, NOTE, NOW);
    await finishMaintenanceOrder(db, staff(), id, finishInput, [], NOW);
    const other = await create();
    await cancelMaintenanceOrder(db, staff(), other.id, REASON, NOW);
    const { id: planId } = await createMaintenancePlan(db, staff(), maintenancePlanSchema.parse({
      title: "Plan secreto", description: "Texto del plan", location: "Portería", priority: "low", assignee: "Juan Plomero",
      startOn: "2026-12-20", every: 1, unit: "week", leadDays: 0,
    }), NOW);
    await pauseMaintenancePlan(db, staff(), planId, NOW);
    const audit = await rows<{ action: string; actor_type: string; before: unknown; after: unknown }>(
      "select action, actor_type, `before`, `after` from audit_log where entity_type in ('maintenance_order', 'maintenance_plan') order by created_at, action",
    );
    expect(audit.map((a) => a.action).sort()).toEqual(
      [
        "maintenance_order.created",
        "maintenance_order.updated",
        "maintenance_order.started",
        "maintenance_order.noted",
        "maintenance_order.done",
        "maintenance_order.created",
        "maintenance_order.cancelled",
        "maintenance_plan.created",
        "maintenance_plan.paused",
      ].sort(),
    );
    expect(audit.every((a) => a.actor_type === "user")).toBe(true);
    const text = JSON.stringify(audit);
    for (const secret of [TITLE, "Título nuevo", DESCRIPTION, LOCATION, ASSIGNEE, NOTE, WORK, REASON, "Plan secreto", "Texto del plan", "Portería", "Juan Plomero"]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('"fields":["title"]');
  });
});
