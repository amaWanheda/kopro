import { beforeEach, describe, expect, it, vi } from "vitest";

import { maintenanceOrderSchema, maintenancePlanSchema } from "@/lib/validation/maintenance";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { ADMIN, P1, P2, seedPaymentsFixture } from "@/test/payments-fixture";

import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import {
  archiveMaintenancePlan,
  cancelMaintenanceOrder,
  createMaintenancePlan,
  finishMaintenanceOrder,
  getMaintenanceOrder,
  pauseMaintenancePlan,
  resumeMaintenancePlan,
  updateMaintenanceOrder,
} from "../maintenance";

import type { JobStep } from "./invoicing";
import { generateMaintenanceOrders, runMaintenancePlan, sweepMaintenancePlans } from "./maintenance";

const shared = sharedTestDb();

let sql: TestSql;
let db: Db;

const staff = (projectId = P1): ProjectSession => ({ authUserId: ADMIN, userName: "Ana", role: "admin", projectId, projectName: "Proyecto" });

/** Las 5:00 de Bogotá del día `day`. */
const at5 = (day: string) => new Date(`${day}T10:00:00.000Z`);

const newPlan = (over: Record<string, unknown> = {}, session = staff(), now = at5("2027-01-01")) =>
  createMaintenancePlan(
    db,
    session,
    maintenancePlanSchema.parse({
      title: "Revisar bombas",
      description: "Revisión mensual.",
      location: "Cuarto de bombas",
      priority: "medium",
      startOn: "2027-01-10",
      every: 1,
      unit: "month",
      leadDays: 0,
      ...over,
    }),
    now,
  );

type OrderRow = { id: string; number: number; origin_on: string; due_on: string; status: string; created_by: string | null };

const orders = async () =>
  (
    await sql.query<OrderRow>(
      "select id, number, date_format(origin_on, '%Y-%m-%d') as origin_on, date_format(due_on, '%Y-%m-%d') as due_on, status, created_by from maintenance_orders order by number",
    )
  ).rows;

const run = (day: string, projectId?: string) => generateMaintenanceOrders(db, at5(day), projectId ? { projectId } : {});

const finish = (id: string, day: string) => finishMaintenanceOrder(db, staff(), id, { workDone: "Hecho.", doneOn: day }, [], at5(day));

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
});

describe("tarea diaria de Mantenimiento", () => {
  it("crea la orden del día con la fecha del plan como fecha prevista, registrada como sistema", async () => {
    await newPlan();
    expect(await run("2027-01-09")).toEqual({ plans: 1, created: 0, failed: 0 });
    expect(await run("2027-01-10")).toEqual({ plans: 1, created: 1, failed: 0 });
    const [order] = await orders();
    expect(order).toMatchObject({ number: 1, origin_on: "2027-01-10", due_on: "2027-01-10", status: "pending", created_by: null });
    const audit = (await sql.query<{ actor_type: string; after: string }>("select actor_type, `after` from audit_log where action = 'maintenance_order.created'")).rows;
    expect(audit.map((a) => a.actor_type)).toEqual(["system"]);
    expect(JSON.stringify(audit)).not.toContain("Revisar bombas");
  });

  it("ejecutarla dos veces o dos a la vez no repite órdenes", async () => {
    const plan = await newPlan();
    await run("2027-01-10");
    await run("2027-01-10");
    await Promise.all([run("2027-01-11"), run("2027-01-11"), runMaintenancePlan(db, { projectId: P1, planId: plan.id }, "2027-01-10", at5("2027-01-10"))]);
    expect(await orders()).toHaveLength(1);
  });

  it("dos a la vez sobre un plan nuevo crean una sola orden", async () => {
    await newPlan();
    const results = await Promise.all([run("2027-01-10"), run("2027-01-10"), run("2027-01-10")]);
    expect(results.reduce((sum, r) => sum + r.created, 0)).toBe(1);
    expect(await orders()).toHaveLength(1);
  });

  it("una orden creada mientras la tarea espera el bloqueo del proyecto no repite el número", async () => {
    const plan = await newPlan();
    // Otra persona bloquea el proyecto y crea una orden correctiva (número 1) sin confirmar aún.
    const other = await sql.hold(
      `select id from projects where id = '${P1}' for update;
       insert into maintenance_orders (id, project_id, number, origin, title, description, location, priority, created_by)
       values (uuid(), '${P1}', 1, 'corrective', 'Fuga', 'Fuga en el tubo.', 'Portería', 'high', '${ADMIN}')`,
    );
    const job = runMaintenancePlan(db, { projectId: P1, planId: plan.id }, "2027-01-10", at5("2027-01-10"));
    await other.waitForWaiters(1);
    await other.release();
    expect(await job).toBe("created");
    expect((await orders()).map((o) => o.number)).toEqual([1, 2]);
  });

  it("con la orden anterior abierta no crea otra; al cerrarla sigue con la próxima fecha futura", async () => {
    await newPlan();
    await run("2027-01-10");
    expect((await run("2027-02-10")).created).toBe(0);
    expect((await run("2027-03-10")).created).toBe(0);
    const [first] = await orders();
    // Se cierra el 12/03: las del 10/02 y 10/03 ya pasaron y no se recuperan.
    await finish(first!.id, "2027-03-12");
    expect((await run("2027-03-13")).created).toBe(0);
    expect((await run("2027-04-10")).created).toBe(1);
    expect((await orders()).map((o) => o.origin_on)).toEqual(["2027-01-10", "2027-04-10"]);
  });

  it("cancelar la orden abierta también deja seguir con la próxima fecha futura", async () => {
    await newPlan({ unit: "week", startOn: "2027-01-04" });
    await run("2027-01-04");
    const [first] = await orders();
    await cancelMaintenanceOrder(db, staff(), first!.id, "No hacía falta.", at5("2027-01-20"));
    await run("2027-01-25");
    expect((await orders()).map((o) => o.origin_on)).toEqual(["2027-01-04", "2027-01-25"]);
  });

  it("parada varios días: una sola orden, la de la fecha más reciente que tocaba", async () => {
    await newPlan({ unit: "day", every: 2, startOn: "2027-01-01" });
    expect((await run("2027-01-10")).created).toBe(1);
    expect((await orders()).map((o) => o.origin_on)).toEqual(["2027-01-09"]);
  });

  it("con antelación crea la orden N días antes, con la fecha del plan como prevista", async () => {
    await newPlan({ leadDays: 5 });
    expect((await run("2027-01-04")).created).toBe(0);
    expect((await run("2027-01-05")).created).toBe(1);
    expect((await orders())[0]).toMatchObject({ origin_on: "2027-01-10", due_on: "2027-01-10" });
  });

  it("pausado no crea; reanudado sigue con la próxima fecha futura; archivado no vuelve a crear", async () => {
    const { id } = await newPlan();
    await pauseMaintenancePlan(db, staff(), id, at5("2027-01-02"));
    expect((await run("2027-01-10")).plans).toBe(0);
    await resumeMaintenancePlan(db, staff(), id, at5("2027-02-15"));
    expect((await run("2027-02-16")).created).toBe(0);
    expect((await run("2027-03-10")).created).toBe(1);
    expect((await orders()).map((o) => o.origin_on)).toEqual(["2027-03-10"]);
    await finish((await orders())[0]!.id, "2027-03-10");
    await archiveMaintenancePlan(db, staff(), id, at5("2027-03-11"));
    expect(await run("2027-04-10")).toEqual({ plans: 0, created: 0, failed: 0 });
    // Cerrar una orden de un plan archivado no lo toca (el trigger lo impediría).
    expect(await orders()).toHaveLength(1);
  });

  it("mover la fecha prevista no cambia la fecha de origen; una preventiva no se queda sin fecha", async () => {
    await newPlan();
    await run("2027-01-10");
    const [order] = await orders();
    const edit = (dueOn: string) =>
      updateMaintenanceOrder(
        db,
        staff(),
        order!.id,
        maintenanceOrderSchema.parse({ title: "Revisar bombas", description: "Revisión mensual.", location: "Cuarto de bombas", priority: "high", dueOn }),
        at5("2027-01-11"),
      );
    await edit("2027-01-15");
    expect((await orders())[0]).toMatchObject({ origin_on: "2027-01-10", due_on: "2027-01-15" });
    await expect(edit("")).rejects.toThrow("siempre tiene fecha prevista");
    expect((await getMaintenanceOrder(db, staff(), order!.id, "2027-01-20", { withPqr: false }))?.overdue).toBe(true);
    // El único por plan y fecha de origen impide una segunda orden de la misma fecha.
    await expect(
      sql.exec(
        `insert into maintenance_orders (id, project_id, number, origin, plan_id, origin_on, due_on, title, description, location, priority)
         select uuid(), project_id, 99, 'preventive', plan_id, origin_on, origin_on, 't', 'd', 'l', 'low' from maintenance_orders`,
      ),
    ).rejects.toThrow(/Duplicate/i);
  });

  it("un plan que falla no detiene a los demás", async () => {
    const broken = await newPlan({ title: "Plan A" });
    await newPlan({ title: "Plan B" });
    await newPlan({ title: "Plan C" }, staff(P2));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = await generateMaintenanceOrders(db, at5("2027-01-10"), {
      runPlan: async (database, ref, today, now) => {
        if (ref.planId === broken.id) throw new Error("fallo simulado");
        return runMaintenancePlan(database, ref, today, now);
      },
    });
    expect(result).toEqual({ plans: 3, created: 2, failed: 1 });
    // En el log, solo identificadores.
    expect(warn.mock.calls.join(" ")).toContain(broken.id);
    expect(warn.mock.calls.join(" ")).not.toContain("Plan A");
    warn.mockRestore();
  });

  it("el botón local solo atiende el proyecto de la sesión, y la numeración es por proyecto", async () => {
    await newPlan();
    await newPlan({}, staff(P2));
    expect((await run("2027-01-10", P2)).created).toBe(1);
    expect((await run("2027-01-10")).created).toBe(1);
    expect((await orders()).map((o) => o.number)).toEqual([1, 1]);
  });
});

describe("función de Inngest", () => {
  const step: JobStep = { run: (_id, fn) => fn(), sleep: async () => undefined };

  it("con la sección bloqueada termina sin leer ni escribir datos", async () => {
    const generate = vi.fn();
    expect(await sweepMaintenancePlans(step, { isOpen: () => false, generate })).toEqual({ status: "section_closed" });
    expect(generate).not.toHaveBeenCalled();
  });

  it("con la sección abierta genera las órdenes", async () => {
    await newPlan({ startOn: "2026-01-10" }, staff(), at5("2026-01-01"));
    const result = await sweepMaintenancePlans(step, { isOpen: () => true, generate: (now) => generateMaintenanceOrders(db, now) });
    expect(result).toMatchObject({ status: "done", plans: 1, created: 1 });
  });
});
