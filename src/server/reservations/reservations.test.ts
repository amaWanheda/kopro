import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ClosureInput, ZoneInput } from "@/lib/validation/reservations";
import { zoneFromForm, zoneSchema } from "@/lib/validation/reservations";
import {
  ADMIN,
  handOverL1ToPedro,
  L1,
  L2,
  L3,
  NOW,
  P1,
  P2,
  pedroSession,
  R1,
  R2,
  residentSession,
  seedPaymentsFixture,
  TOTAL,
} from "@/test/payments-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import {
  EVENTS_SECRET,
  signedWompiEvent,
  wompiTransaction,
} from "@/test/wompi-webhook";

import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { createPaymentIntent } from "../payments/intents";
import { BALANCE_UNAVAILABLE } from "../payments/lot-fees";
import { handleWompiWebhook } from "../payments/webhook";
import { ForbiddenError } from "../session";

import {
  ARREARS_MESSAGE,
  cancelOwnReservation,
  createReservation,
  decideReservation,
  getPortalReservations,
  getStaffAgenda,
  listUpcomingForStaff,
  lotInArrears,
} from "./bookings";
import { ZONE_UNAVAILABLE } from "./schedule";
import {
  createClosure,
  createZone,
  endClosureEarly,
  listZonesForStaff,
  reviewClosure,
  setZoneStatus,
  updateZone,
} from "./zones";

const shared = sharedTestDb();

let sql: TestSql;
let db: Db;

const staff = (
  role: ProjectSession["role"] = "admin",
  over: Partial<ProjectSession> = {},
): ProjectSession => ({
  authUserId: ADMIN,
  userName: "Ana",
  role,
  projectId: P1,
  projectName: "Proyecto A",
  ...over,
});

const rows = async <T = Record<string, unknown>>(statement: string) =>
  (await sql.query<T>(statement)).rows;

/** Abierta todos los días de 08:00 a 22:00, gratis, confirma al momento y admite lotes en mora. */
const zoneInput = (over: Partial<ZoneInput> = {}): ZoneInput => ({
  name: "Salón social",
  description: "Salón con cocina",
  rules: "Sin música después de las 10 p. m.",
  capacity: 40,
  minDurationMinutes: 60,
  maxDurationMinutes: 240,
  bufferMinutes: 0,
  minAdvanceHours: 0,
  maxAdvanceDays: 60,
  maxFuturePerLot: 2,
  cancelHoursBefore: 24,
  requiresApproval: false,
  allowDelinquent: true,
  price: 0,
  hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
    weekday,
    opensMinute: 8 * 60,
    closesMinute: 22 * 60,
  })),
  ...over,
});

/** Sábado 19/12/2026 (NOW es el viernes 18 a las 10:00 de Bogotá). */
const slot = (
  zoneId: string,
  start = "10:00",
  durationMinutes = 120,
  day = "2026-12-19",
) => ({
  zoneId,
  day,
  start: Number(start.slice(0, 2)) * 60 + Number(start.slice(3)),
  durationMinutes,
  attendees: 10,
});

const closure = (
  zoneId: string,
  from: string,
  to: string,
  reason = "Arreglo del techo",
): ClosureInput => ({
  zoneId,
  startsAt: {
    day: from.slice(0, 10),
    minute: Number(from.slice(11, 13)) * 60 + Number(from.slice(14, 16)),
  },
  endsAt: {
    day: to.slice(0, 10),
    minute: Number(to.slice(11, 13)) * 60 + Number(to.slice(14, 16)),
  },
  reason,
});

const hoursLater = (h: number) => new Date(NOW.getTime() + h * 3_600_000);

/** Pedro pasa a ser residente de L2 (lote del mismo proyecto). */
const pedroOnL2 = () =>
  sql.exec(
    `insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P1}', '${L2}', '${R2}', 'owner')`,
  );
const pedro = () =>
  pedroSession({ lotId: L2, lotLabel: "Manzana 4 · Lote 13" });

async function payAll() {
  await createPaymentIntent(
    db,
    residentSession(),
    { mode: "total", amount: TOTAL },
    { today: "2026-12-18", now: NOW, newReference: () => "KP-1" },
  );
  const tx = wompiTransaction({
    id: "tx-KP-1",
    reference: "KP-1",
    amountInCents: TOTAL * 100,
  });
  const status = await handleWompiWebhook(
    db,
    signedWompiEvent(
      { ...tx, status: "APPROVED" },
      { timestamp: Math.floor(NOW.getTime() / 1000) },
    ),
    null,
    {
      eventsSecret: EVENTS_SECRET,
      environment: "sandbox",
      getTransaction: async () => tx,
    },
  );
  expect(status).toBe(200);
}

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  vi.restoreAllMocks();
});

describe("zonas", () => {
  it("el formulario del panel se valida con Zod: horario por día, cierre al día siguiente y día cerrado", () => {
    const form = new FormData();
    for (const [k, v] of Object.entries({
      name: "BBQ",
      description: "Zona de asados",
      rules: "Dejar limpio",
      capacity: "20",
      minDurationMinutes: "60",
      maxDurationMinutes: "300",
      bufferMinutes: "30",
      minAdvanceHours: "24",
      maxAdvanceDays: "30",
      maxFuturePerLot: "1",
      cancelHoursBefore: "48",
      requiresApproval: "on",
      price: "50.000",
      open_5: "on",
      opens_5: "14:00",
      closes_5: "02:00",
      opens_6: "10:00",
      closes_6: "18:00",
    })) {
      form.set(k, v);
    }
    const zone = zoneSchema.parse(zoneFromForm(form));
    expect(zone).toMatchObject({
      price: 50_000,
      requiresApproval: true,
      allowDelinquent: false,
      hours: [{ weekday: 5, opensMinute: 840, closesMinute: 120 }],
    });
    form.set("maxDurationMinutes", "30");
    expect(zoneSchema.safeParse(zoneFromForm(form)).success).toBe(false);
  });

  it("crear, editar (con antes y después en audit_log), desactivar y activar", async () => {
    const { id } = await createZone(db, staff(), zoneInput());
    await updateZone(db, staff(), id, zoneInput({ capacity: 30 }));
    await setZoneStatus(db, staff(), id, "inactive");
    expect(
      (await getPortalReservations(db, residentSession(), {}, NOW)).zones,
    ).toEqual([]);
    await expect(
      createReservation(db, residentSession(), slot(id), NOW),
    ).rejects.toThrow(ZONE_UNAVAILABLE);
    await setZoneStatus(db, staff(), id, "active");
    expect(
      (await getPortalReservations(db, residentSession(), {}, NOW)).zones.map(
        (z) => z.capacity,
      ),
    ).toEqual([30]);

    const audit = await rows<{
      action: string;
      before: { capacity?: number } | null;
      after: { capacity?: number } | null;
    }>(
      `select action, \`before\`, \`after\` from audit_log where entity_type = 'reservation_zone' order by created_at, action`,
    );
    expect(audit.map((a) => a.action)).toEqual([
      "reservation_zone.created",
      "reservation_zone.updated",
      "reservation_zone.deactivated",
      "reservation_zone.activated",
    ]);
    expect(audit[1]).toMatchObject({
      before: { capacity: 40 },
      after: { capacity: 30 },
    });
    await expect(createZone(db, staff(), zoneInput())).rejects.toThrow(
      "Ya hay una zona con ese nombre.",
    );
  });

  it("una zona con costo se guarda y se reserva apartando el horario mientras se paga (el cobro, en reservation-payments.test.ts)", async () => {
    const { id } = await createZone(db, staff(), zoneInput({ price: 80_000 }));
    expect((await listZonesForStaff(db, staff(), NOW))[0]?.price).toBe(80_000);
    const portal = await getPortalReservations(
      db,
      residentSession(),
      { zoneId: id, day: "2026-12-19" },
      NOW,
    );
    expect(portal.availability?.options.length).toBeGreaterThan(0);
    expect(
      await createReservation(db, residentSession(), slot(id), NOW),
    ).toMatchObject({ status: "awaiting_payment", intent: { amount: 80_000 } });
    expect(await rows(`select status, price from reservations`)).toEqual([
      { status: "awaiting_payment", price: 80_000 },
    ]);
  });
});

describe("reservar", () => {
  it("confirma al momento, guarda en UTC y queda en audit_log sin datos personales", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    expect(
      await createReservation(db, residentSession(), slot(zoneId), NOW),
    ).toMatchObject({ status: "confirmed" });
    expect(
      await rows(
        `select cast(starts_at as char) as s, cast(ends_at as char) as e, cast(cancel_until as char) as c, lot_id, resident_id from reservations`,
      ),
    ).toEqual([
      {
        s: "2026-12-19 15:00:00.000",
        e: "2026-12-19 17:00:00.000",
        c: "2026-12-18 15:00:00.000",
        lot_id: L1,
        resident_id: R1,
      },
    ]);
    const [audit] = await rows<{ actor_resident_id: string; after: unknown }>(
      `select actor_resident_id, \`after\` from audit_log where action = 'reservation.created'`,
    );
    expect(audit?.actor_resident_id).toBe(R1);
    expect(JSON.stringify(audit?.after)).not.toContain("Laura");
  });

  it("dos reservas a la vez del mismo horario: solo entra una", async () => {
    await pedroOnL2();
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const results = await Promise.allSettled([
      createReservation(db, residentSession(), slot(zoneId), NOW),
      createReservation(db, pedro(), slot(zoneId, "11:00"), NOW),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected");
    expect(
      rejected?.status === "rejected" && (rejected.reason as Error).message,
    ).toBe("Ese horario ya está ocupado.");
    expect(await rows(`select id from reservations`)).toHaveLength(1);
  });

  it("reservas seguidas sin cruce y tiempo libre entre reservas", async () => {
    await pedroOnL2();
    const { id: zoneId } = await createZone(
      db,
      staff(),
      zoneInput({ bufferMinutes: 30 }),
    );
    await createReservation(db, residentSession(), slot(zoneId, "10:00"), NOW);
    await expect(
      createReservation(db, pedro(), slot(zoneId, "12:00"), NOW),
    ).rejects.toThrow("Ese horario ya está ocupado.");
    await createReservation(db, pedro(), slot(zoneId, "12:30"), NOW);
    // Sin tiempo libre en otra zona, una detrás de otra.
    const { id: bbq } = await createZone(
      db,
      staff(),
      zoneInput({ name: "BBQ" }),
    );
    await createReservation(db, residentSession(), slot(bbq, "10:00"), NOW);
    await createReservation(db, pedro(), slot(bbq, "12:00"), NOW);
  });

  it("máximo de reservas futuras por lote; una cancelada ya no cuenta", async () => {
    const { id: zoneId } = await createZone(
      db,
      staff(),
      zoneInput({ maxFuturePerLot: 1 }),
    );
    const first = await createReservation(
      db,
      residentSession(),
      slot(zoneId),
      NOW,
    );
    await expect(
      createReservation(
        db,
        residentSession(),
        slot(zoneId, "10:00", 120, "2026-12-20"),
        NOW,
      ),
    ).rejects.toThrow(
      "Tu lote ya tiene 1 reserva futura en esta zona, el máximo permitido.",
    );
    await cancelOwnReservation(db, residentSession(), first.id, NOW);
    await createReservation(
      db,
      residentSession(),
      slot(zoneId, "10:00", 120, "2026-12-20"),
      NOW,
    );
  });

  it("lote en mora: rechazado si la zona no lo permite; en días de gracia sí reserva", async () => {
    const { id: zoneId } = await createZone(
      db,
      staff(),
      zoneInput({ allowDelinquent: false }),
    );
    await expect(
      createReservation(db, residentSession(), slot(zoneId), NOW),
    ).rejects.toThrow(ARREARS_MESSAGE);
    const { id: open } = await createZone(
      db,
      staff(),
      zoneInput({ name: "Cancha", allowDelinquent: true }),
    );
    await createReservation(db, residentSession(), slot(open), NOW);

    await payAll();
    await createReservation(db, residentSession(), slot(zoneId), NOW);
    // Días de gracia: la cuota de diciembre vence el 1 y se paga sin mora hasta el 5.
    expect(
      lotInArrears(
        [{ capital: 348_000, interest: 0, graceUntil: "2026-12-05" }],
        "2026-12-05",
      ),
    ).toBe(false);
    expect(
      lotInArrears(
        [{ capital: 348_000, interest: 0, graceUntil: "2026-12-05" }],
        "2026-12-06",
      ),
    ).toBe(true);
    expect(
      lotInArrears(
        [{ capital: 0, interest: 0, graceUntil: "2026-10-05" }],
        "2026-12-06",
      ),
    ).toBe(false);
  });

  it("lote en días de gracia, con la base: la cuota del mes aún no lo pone en mora", async () => {
    const { id: zoneId } = await createZone(
      db,
      staff(),
      zoneInput({ allowDelinquent: false }),
    );
    // El 3 de octubre Laura solo debe la cuota de octubre, que vence el 1 y se paga sin mora hasta el 5.
    const oct3 = new Date("2026-10-03T15:00:00.000Z");
    await createReservation(
      db,
      residentSession(),
      slot(zoneId, "10:00", 120, "2026-10-04"),
      oct3,
    );
    const oct7 = new Date("2026-10-07T15:00:00.000Z");
    await expect(
      createReservation(
        db,
        residentSession(),
        slot(zoneId, "10:00", 120, "2026-10-08"),
        oct7,
      ),
    ).rejects.toThrow(ARREARS_MESSAGE);
  });

  it("sin IBC para calcular el saldo: mensaje genérico y alerta, si la zona no admite mora", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { id: zoneId } = await createZone(
      db,
      staff(),
      zoneInput({ allowDelinquent: false }),
    );
    await sql.exec(`delete from ibc_rates where month = '2026-12-01'`);
    await expect(
      createReservation(db, residentSession(), slot(zoneId), NOW),
    ).rejects.toThrow(BALANCE_UNAVAILABLE);
    expect(
      await rows(
        `select kind, lot_id from payment_alerts where kind = 'missing_parameter'`,
      ),
    ).toEqual([{ kind: "missing_parameter", lot_id: L1 }]);
    // Una zona que admite mora no necesita el saldo.
    const { id: open } = await createZone(
      db,
      staff(),
      zoneInput({ name: "Cancha" }),
    );
    await createReservation(db, residentSession(), slot(open), NOW);
  });

  it("zona o lote de otro proyecto", async () => {
    const other = staff("admin", { projectId: P2, projectName: "Proyecto B" });
    await sql.exec(
      `insert into staff_project_access (user_id, project_id) values ('${ADMIN}', '${P2}')`,
    );
    const { id: foreign } = await createZone(db, other, zoneInput());
    await expect(
      createReservation(db, residentSession(), slot(foreign), NOW),
    ).rejects.toThrow(ZONE_UNAVAILABLE);
    await expect(updateZone(db, staff(), foreign, zoneInput())).rejects.toThrow(
      "La zona no existe.",
    );
    await expect(
      setZoneStatus(db, staff(), foreign, "inactive"),
    ).rejects.toThrow("La zona no existe.");
    expect(
      await getStaffAgenda(db, staff(), foreign, "2026-12-19", NOW),
    ).toBeNull();
    // Una sesión de residente con un lote de otro proyecto no reserva en este.
    const { id: mine } = await createZone(db, staff(), zoneInput());
    await expect(
      createReservation(db, residentSession({ lotId: L3 }), slot(mine), NOW),
    ).rejects.toThrow();
    expect(await rows(`select id from reservations`)).toEqual([]);

    const r = await createReservation(db, residentSession(), slot(mine), NOW);
    await expect(
      decideReservation(db, other, r.id, "cancel", "No aplica", NOW),
    ).rejects.toThrow("La reserva no existe.");
    expect(await listUpcomingForStaff(db, other, NOW)).toEqual([]);
  });

  it("el residente no ve datos ajenos: solo «Ocupado», y no puede cancelar la de otro", async () => {
    await pedroOnL2();
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const theirs = await createReservation(
      db,
      pedro(),
      slot(zoneId, "14:00"),
      NOW,
    );
    const portal = await getPortalReservations(
      db,
      residentSession(),
      { zoneId, day: "2026-12-19" },
      NOW,
    );
    expect(portal.mine).toEqual([]);
    expect(portal.availability?.busy).toEqual([
      {
        start: new Date("2026-12-19T19:00:00.000Z"),
        end: new Date("2026-12-19T21:00:00.000Z"),
        kind: "reserved",
      },
    ]);
    const text = JSON.stringify(portal);
    for (const secret of ["Pedro", theirs.id, L2, R2])
      expect(text).not.toContain(secret);
    await expect(
      cancelOwnReservation(db, residentSession(), theirs.id, NOW),
    ).rejects.toThrow("La reserva no existe.");
  });
});

describe("cancelar y decidir", () => {
  it("cancelación fuera de plazo; cambiar la zona no cambia el plazo de lo ya reservado", async () => {
    const { id: zoneId } = await createZone(
      db,
      staff(),
      zoneInput({ cancelHoursBefore: 12 }),
    );
    // Sábado 19 a las 10:00: se puede cancelar hasta el viernes 18 a las 22:00.
    const r = await createReservation(db, residentSession(), slot(zoneId), NOW);
    await updateZone(db, staff(), zoneId, zoneInput({ cancelHoursBefore: 48 }));
    await expect(
      cancelOwnReservation(db, residentSession(), r.id, hoursLater(12.5)),
    ).rejects.toThrow("Ya pasó el plazo para cancelar");
    await cancelOwnReservation(db, residentSession(), r.id, hoursLater(11));
    expect(
      await rows(
        `select status, status_changed_by_resident_id from reservations`,
      ),
    ).toEqual([{ status: "cancelled", status_changed_by_resident_id: R1 }]);
    await expect(
      cancelOwnReservation(db, residentSession(), r.id, hoursLater(11)),
    ).rejects.toThrow("ya no se puede cancelar");
  });

  it("con aprobación: pendiente ocupa, se aprueba o se rechaza con motivo; si llega su hora sin aprobarse, vence", async () => {
    await pedroOnL2();
    const { id: zoneId } = await createZone(
      db,
      staff(),
      zoneInput({ requiresApproval: true }),
    );
    const a = await createReservation(
      db,
      residentSession(),
      slot(zoneId, "10:00"),
      NOW,
    );
    expect(a.status).toBe("pending");
    await expect(
      createReservation(db, pedro(), slot(zoneId, "10:00"), NOW),
    ).rejects.toThrow("Ese horario ya está ocupado.");

    await expect(
      decideReservation(db, staff(), a.id, "reject", null, NOW),
    ).rejects.toThrow("motivo");
    await decideReservation(
      db,
      staff(),
      a.id,
      "reject",
      "La fecha está reservada para la asamblea",
      NOW,
    );
    const mine = (await getPortalReservations(db, residentSession(), {}, NOW))
      .mine;
    expect(mine).toEqual([
      expect.objectContaining({
        status: "rejected",
        reason: "La fecha está reservada para la asamblea",
        canCancel: false,
      }),
    ]);

    // El horario quedó libre.
    const b = await createReservation(db, pedro(), slot(zoneId, "10:00"), NOW);
    await decideReservation(db, staff(), b.id, "approve", null, NOW);
    expect(
      (await listUpcomingForStaff(db, staff(), NOW)).map((r) => r.status),
    ).toEqual(["confirmed"]);

    // Una pendiente que llega a su hora sin aprobarse: vencida, ya no ocupa ni se aprueba.
    const c = await createReservation(
      db,
      residentSession(),
      slot(zoneId, "15:00"),
      NOW,
    );
    const startC = new Date("2026-12-19T20:00:00.000Z");
    await expect(
      decideReservation(db, staff(), c.id, "approve", null, startC),
    ).rejects.toThrow("venció");
    expect(
      (
        await getPortalReservations(db, residentSession(), {}, startC)
      ).mine.find((r) => r.id === c.id)?.status,
    ).toBe("expired");
    expect(
      (await listUpcomingForStaff(db, staff(), startC)).map((r) => r.id),
    ).not.toContain(c.id);
    const agenda = await getStaffAgenda(
      db,
      staff(),
      zoneId,
      "2026-12-19",
      startC,
    );
    expect(agenda?.reservations.map((r) => r.status).sort()).toEqual([
      "confirmed",
      "expired",
      "rejected",
    ]);
  });

  it("cancelar desde el panel exige motivo, que ve el residente", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const r = await createReservation(db, residentSession(), slot(zoneId), NOW);
    await expect(
      decideReservation(db, staff(), r.id, "cancel", "", NOW),
    ).rejects.toThrow("motivo");
    await decideReservation(
      db,
      staff(),
      r.id,
      "cancel",
      "Corte de agua programado",
      NOW,
    );
    expect(
      (await getPortalReservations(db, residentSession(), {}, NOW)).mine[0],
    ).toMatchObject({
      status: "cancelled",
      reason: "Corte de agua programado",
    });
    await expect(sql.exec(`delete from reservations`)).rejects.toThrow(
      /no se borran/,
    );
  });

  it("si el residente deja el lote, sus reservas futuras se marcan para la administración", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    await createReservation(db, residentSession(), slot(zoneId), NOW);
    expect((await listUpcomingForStaff(db, staff(), NOW))[0]).toMatchObject({
      residentName: "Laura Gómez",
      blockNumber: "4",
      lotNumber: "12",
      residentLeft: false,
    });
    await handOverL1ToPedro(sql);
    expect((await listUpcomingForStaff(db, staff(), NOW))[0]).toMatchObject({
      residentLeft: true,
      status: "confirmed",
    });
  });
});

describe("mantenimiento", () => {
  it("enumera las reservas que se cruzan, pide confirmarlas y las cancela con el motivo en la misma transacción", async () => {
    await pedroOnL2();
    const { id: zoneId } = await createZone(
      db,
      staff(),
      zoneInput({ requiresApproval: true }),
    );
    const a = await createReservation(
      db,
      residentSession(),
      slot(zoneId, "10:00"),
      NOW,
    );
    const b = await createReservation(db, pedro(), slot(zoneId, "16:00"), NOW);
    await decideReservation(db, staff(), b.id, "approve", null, NOW);
    const outside = await createReservation(
      db,
      residentSession(),
      slot(zoneId, "10:00", 120, "2026-12-21"),
      NOW,
    );

    const input = closure(zoneId, "2026-12-19T09:00", "2026-12-20T09:00");
    const conflicts = await reviewClosure(db, staff(), input, NOW);
    expect(conflicts.map((c) => [c.id, c.status, c.lotNumber])).toEqual([
      [a.id, "pending", "12"],
      [b.id, "confirmed", "13"],
    ]);
    await expect(createClosure(db, staff(), input, [], NOW)).rejects.toThrow(
      "Revisa de nuevo",
    );
    await expect(
      createClosure(db, staff(), input, [a.id], NOW),
    ).rejects.toThrow("Revisa de nuevo");
    expect(await rows(`select id from reservation_closures`)).toEqual([]);

    const created = await createClosure(db, staff(), input, [a.id, b.id], NOW);
    expect(created.cancelled).toBe(2);
    expect(
      await rows(
        `select id, status, status_reason, closure_id from reservations order by starts_at`,
      ),
    ).toEqual([
      {
        id: a.id,
        status: "cancelled",
        status_reason: "Arreglo del techo",
        closure_id: created.id,
      },
      {
        id: b.id,
        status: "cancelled",
        status_reason: "Arreglo del techo",
        closure_id: created.id,
      },
      {
        id: outside.id,
        status: "pending",
        status_reason: null,
        closure_id: null,
      },
    ]);
    const audit = await rows<{ action: string }>(
      `select action from audit_log where action like 'reservation_closure.%' or (action = 'reservation.cancelled')`,
    );
    expect(audit.map((x) => x.action).sort()).toEqual([
      "reservation.cancelled",
      "reservation.cancelled",
      "reservation_closure.created",
    ]);

    // El residente ve el motivo en su reserva y en la zona.
    const portal = await getPortalReservations(
      db,
      residentSession(),
      { zoneId, day: "2026-12-19" },
      NOW,
    );
    expect(portal.mine.find((r) => r.id === a.id)).toMatchObject({
      status: "cancelled",
      reason: "Arreglo del techo",
    });
    expect(portal.zones[0]?.closures).toEqual([
      expect.objectContaining({
        reason: "Arreglo del techo",
        end: new Date("2026-12-20T14:00:00.000Z"),
      }),
    ]);
    // Solo queda la hora antes del cierre.
    expect(portal.availability?.options.map((o) => o.durations)).toEqual([
      [60],
    ]);
    await expect(
      createReservation(db, residentSession(), slot(zoneId, "12:00"), NOW),
    ).rejects.toThrow("cerrada por mantenimiento");
  });

  it("terminado antes: la zona vuelve a estar disponible", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const { id } = await createClosure(
      db,
      staff(),
      closure(zoneId, "2026-12-18T09:00", "2026-12-25T09:00"),
      [],
      NOW,
    );
    await expect(
      createReservation(db, residentSession(), slot(zoneId), NOW),
    ).rejects.toThrow("cerrada por mantenimiento");
    await endClosureEarly(db, staff(), id, NOW);
    await createReservation(db, residentSession(), slot(zoneId), NOW);
    await expect(endClosureEarly(db, staff(), id, NOW)).rejects.toThrow(
      "ya terminó",
    );
    expect(
      await rows(
        `select cast(ended_early_at as char) as e from reservation_closures`,
      ),
    ).toEqual([{ e: "2026-12-18 15:00:00.000" }]);

    // Uno futuro terminado antes de empezar no cierra nada.
    const future = await createClosure(
      db,
      staff(),
      closure(zoneId, "2026-12-22T09:00", "2026-12-23T09:00"),
      [],
      NOW,
    );
    await endClosureEarly(db, staff(), future.id, NOW);
    expect((await listZonesForStaff(db, staff(), NOW))[0]?.closures).toEqual(
      [],
    );
    await expect(sql.exec(`delete from reservation_closures`)).rejects.toThrow(
      /no se borran/,
    );
  });
});

describe("permisos", () => {
  it("crear y cambiar: superadmin y admin; consejo y contador solo ven", async () => {
    const { id: zoneId } = await createZone(
      db,
      staff("superadmin"),
      zoneInput(),
    );
    const r = await createReservation(db, residentSession(), slot(zoneId), NOW);
    for (const role of ["consejo", "contador"] as const) {
      await expect(
        createZone(db, staff(role), zoneInput({ name: "Otra" })),
      ).rejects.toThrow(ForbiddenError);
      await expect(
        updateZone(db, staff(role), zoneId, zoneInput()),
      ).rejects.toThrow(ForbiddenError);
      await expect(
        setZoneStatus(db, staff(role), zoneId, "inactive"),
      ).rejects.toThrow(ForbiddenError);
      await expect(
        reviewClosure(
          db,
          staff(role),
          closure(zoneId, "2026-12-19T09:00", "2026-12-19T10:00"),
          NOW,
        ),
      ).rejects.toThrow(ForbiddenError);
      await expect(
        createClosure(
          db,
          staff(role),
          closure(zoneId, "2026-12-19T09:00", "2026-12-19T10:00"),
          [],
          NOW,
        ),
      ).rejects.toThrow(ForbiddenError);
      await expect(endClosureEarly(db, staff(role), r.id, NOW)).rejects.toThrow(
        ForbiddenError,
      );
      await expect(
        decideReservation(db, staff(role), r.id, "cancel", "Motivo", NOW),
      ).rejects.toThrow(ForbiddenError);
      expect(await listZonesForStaff(db, staff(role), NOW)).toHaveLength(1);
      expect(await listUpcomingForStaff(db, staff(role), NOW)).toHaveLength(1);
      expect(
        await getStaffAgenda(db, staff(role), zoneId, "2026-12-19", NOW),
      ).not.toBeNull();
    }
    await expect(
      createReservation(
        db,
        { ...residentSession(), role: "admin" } as never,
        slot(zoneId),
        NOW,
      ),
    ).rejects.toThrow(ForbiddenError);
    await expect(
      listZonesForStaff(db, residentSession() as never, NOW),
    ).rejects.toThrow(ForbiddenError);
    expect(await rows(`select status from reservations`)).toEqual([
      { status: "confirmed" },
    ]);
  });
});
