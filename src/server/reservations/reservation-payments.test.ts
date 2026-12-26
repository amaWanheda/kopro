import { beforeEach, describe, expect, it } from "vitest";

import type { ClosureInput, ZoneInput } from "@/lib/validation/reservations";
import {
  insertRange,
  insertVatRate,
  invoiceRequestIdOf,
  storeResidentDocument,
  TEST_ISSUER,
  TEST_PII_KEYRING,
} from "@/test/invoicing-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import {
  ADMIN,
  L1,
  L2,
  L3,
  NOW,
  P1,
  P2,
  pedroSession,
  R2,
  residentSession,
  seedPaymentsFixture,
  TODAY,
  TOTAL,
} from "@/test/payments-fixture";
import {
  EVENTS_SECRET,
  signedWompiEvent,
  wompiTransaction,
} from "@/test/wompi-webhook";

import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import {
  processCreditNoteRequest,
  issueManualCreditNote,
  RESERVATION_INVOICE_WITHOUT_REBATE,
} from "../invoicing/credit-notes";
import { processInvoiceRequest } from "../invoicing/requests";
import { getCheckoutResult } from "../payments/checkout-result";
import { createPaymentIntent } from "../payments/intents";
import { computeLotBalance } from "../payments/lot-fees";
import { listPaymentRecords } from "../payments/records";
import { handleWompiWebhook, reversePayment } from "../payments/webhook";
import { assertSectionAvailable, SectionUnavailableError } from "../sections";
import { ForbiddenError } from "../session";

import {
  ANOTHER_HOLD_MESSAGE,
  cancelOwnReservation,
  createReservation,
  decideReservation,
  getPortalReservations,
  LATE_PAYMENT_REASON,
  PAYMENT_UNAVAILABLE,
  REVERSED_PAYMENT_REASON,
  startReservationPayment,
} from "./bookings";
import { listReservationRefunds, recordReservationRefund } from "./refunds";
import { NO_TIME_TO_PAY } from "./schedule";
import { createClosure, createZone, reviewClosure, updateZone } from "./zones";

/**
 * Cobro de las reservas (fase 2): apartado, pago por el webhook, pago tardío,
 * devoluciones, reversión, factura y nota crédito. El dinero de una reserva
 * nunca toca cuotas, mora ni saldo a favor.
 */

const shared = sharedTestDb();
let sql: TestSql;
let db: Db;

const rows = async <T = Record<string, unknown>>(
  statement: string,
  params: unknown[] = [],
) => (await sql.query<T>(statement, params)).rows;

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

const PRICE = 50_000;
const MIN = 60_000;
const at = (minutes: number) => new Date(NOW.getTime() + minutes * MIN);

/** Zona con costo, abierta todos los días de 08:00 a 22:00, sin aprobación y que admite lotes en mora. */
const zoneInput = (over: Partial<ZoneInput> = {}): ZoneInput => ({
  name: "BBQ",
  description: "Zona de asados",
  rules: "Dejar limpio",
  capacity: 20,
  minDurationMinutes: 60,
  maxDurationMinutes: 240,
  bufferMinutes: 0,
  minAdvanceHours: 0,
  maxAdvanceDays: 60,
  maxFuturePerLot: 2,
  cancelHoursBefore: 12,
  requiresApproval: false,
  allowDelinquent: true,
  price: PRICE,
  hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
    weekday,
    opensMinute: 8 * 60,
    closesMinute: 22 * 60,
  })),
  ...over,
});

/** Sábado 19/12/2026 a las 10:00 de Bogotá (NOW es el viernes 18 a las 10:00): empieza 24 h después de NOW. */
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
const SLOT_START = at(24 * 60);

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

let refCount = 0;
const newReference = () => `KP-R${++refCount}`;

/** Aparta un horario de la zona; devuelve la reserva y la referencia de su intento. */
async function hold(
  zoneId: string,
  session = residentSession(),
  now = NOW,
  start = "10:00",
) {
  const created = await createReservation(
    db,
    session,
    slot(zoneId, start),
    now,
    { newReference },
  );
  return {
    id: created.id,
    status: created.status,
    reference: created.intent?.reference ?? "",
    amount: created.intent?.amount ?? 0,
    intent: created.intent,
  };
}

/** Wompi avisa la transacción de una referencia (aprobada por defecto), procesada en `when`. */
async function wompi(
  reference: string,
  when: Date,
  { amount = PRICE, status = "APPROVED", txId = `tx-${reference}` } = {},
): Promise<number> {
  const tx = wompiTransaction({
    id: txId,
    reference,
    amountInCents: amount * 100,
    status: status === "APPROVED" ? "approved" : "declined",
    createdAt: when,
    finalizedAt: when,
  });
  return handleWompiWebhook(
    db,
    signedWompiEvent(
      { ...tx, status },
      { timestamp: Math.floor(when.getTime() / 1000) },
    ),
    null,
    {
      eventsSecret: EVENTS_SECRET,
      environment: "sandbox",
      getTransaction: async (id: string) => (id === tx.id ? tx : null),
      now: () => when,
    },
  );
}

const voidPayment = (reference: string, when: Date) =>
  reversePayment(
    db,
    {
      ...wompiTransaction({
        id: `tx-${reference}`,
        reference,
        amountInCents: PRICE * 100,
      }),
      status: "voided",
    },
    undefined,
    when,
  );

const reservation = async (id: string) =>
  (
    await rows<{
      status: string;
      status_reason: string | null;
      payment_id: string | null;
      price: number;
      hold_until: string | null;
    }>(
      "select status, status_reason, payment_id, price, cast(hold_until as char) as hold_until from reservations where id = ?",
      [id],
    )
  )[0];
const refunds = () =>
  rows<{
    id: string;
    status: string;
    origin: string;
    amount: number;
    payment_id: string;
    reservation_id: string;
  }>(
    "select id, status, origin, amount, payment_id, reservation_id from reservation_refunds order by created_at, id",
  );
const reservationPayments = () =>
  rows<{ id: string; amount: number; receipt_number: number | null }>(
    "select p.id, p.amount, r.number as receipt_number from payments p join payment_intents i on i.id = p.intent_id left join receipts r on r.payment_id = p.id where i.purpose = 'reservation' order by r.number",
  );
const openAlerts = (kind: string) =>
  rows<{ id: string; reason: string | null }>(
    "select id, reason from payment_alerts where kind = ? and reviewed_at is null",
    [kind],
  );

/** Lo que importa del dinero de las cuotas del lote: saldo, mora, imputaciones y saldo a favor. */
async function feeMoney(lotId = L1) {
  const balance = await computeLotBalance(db, { projectId: P1, lotId }, TODAY);
  const [counts] = await rows<{ allocations: number; credits: number }>(
    "select (select count(*) from payment_allocations where lot_id = ?) as allocations, (select count(*) from lot_credits where lot_id = ?) as credits",
    [lotId, lotId],
  );
  return { total: balance.total, counts };
}

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  refCount = 0;
});

describe("apartado y pago a tiempo", () => {
  it("sin aprobación: aparta el horario con el valor de la zona y el webhook confirma, con comprobante, factura pendiente y audit_log", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const held = await hold(zoneId);
    expect(held).toMatchObject({ status: "awaiting_payment", amount: PRICE });
    expect(held.intent?.expiresAt).toEqual(at(30));
    expect(await reservation(held.id)).toMatchObject({
      status: "awaiting_payment",
      price: PRICE,
      hold_until: "2026-12-18 15:40:00.000",
    });
    // El intento es de la reserva: sin imputación a cuotas.
    expect(
      await rows("select purpose, reservation_id, amount from payment_intents"),
    ).toEqual([
      { purpose: "reservation", reservation_id: held.id, amount: PRICE },
    ]);
    expect(
      await rows("select intent_id from payment_intent_allocations"),
    ).toEqual([]);

    expect(await wompi(held.reference, at(5))).toBe(200);
    const payment = (await reservationPayments())[0];
    expect(payment).toMatchObject({ amount: PRICE, receipt_number: 1 });
    expect(await reservation(held.id)).toMatchObject({
      status: "confirmed",
      payment_id: payment?.id,
    });
    expect(await rows("select status from invoice_requests")).toEqual([
      { status: "pending" },
    ]);
    expect(await refunds()).toEqual([]);

    const audit = await rows<{ action: string; after: unknown }>(
      "select action, `after` from audit_log where entity_type in ('reservation', 'payment', 'payment_intent') order by created_at, action",
    );
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        "reservation.created",
        "payment_intent.created",
        "payment.approved",
        "reservation.confirmed",
      ]),
    );
    // Sin datos personales en el registro.
    expect(JSON.stringify(audit)).not.toMatch(/Laura|4050|Gómez/);
  });

  it("el portal muestra el plazo para pagar y que se puede pagar; vencido el apartado, «Vencida por falta de pago» y el horario se libera", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    await hold(zoneId);
    const mine = (await getPortalReservations(db, residentSession(), {}, at(1)))
      .mine[0];
    expect(mine).toMatchObject({
      status: "awaiting_payment",
      price: PRICE,
      canPay: true,
      canCancel: true,
      paid: false,
    });
    expect(mine?.payUntil).toEqual(at(40));

    const later = await getPortalReservations(
      db,
      residentSession(),
      { zoneId, day: "2026-12-19" },
      at(41),
    );
    expect(later.mine[0]).toMatchObject({
      status: "payment_expired",
      canPay: false,
      canCancel: false,
    });
    expect(later.availability?.busy).toEqual([]);
    // Otro lote ya puede apartar ese horario.
    await sql.exec(
      `insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P1}', '${L2}', '${R2}', 'owner')`,
    );
    expect(
      await hold(zoneId, pedroSession({ lotId: L2 }), at(41)),
    ).toMatchObject({ status: "awaiting_payment" });
  });

  it("al volver de Wompi, el resultado habla de la reserva", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const held = await hold(zoneId);
    const tx = wompiTransaction({
      id: "tx-back",
      reference: held.reference,
      amountInCents: PRICE * 100,
    });
    expect(
      await getCheckoutResult(db, residentSession(), "tx-back", {
        getTransaction: async () => tx,
      }),
    ).toEqual({
      kind: "approved",
      reference: held.reference,
      amount: PRICE,
      reservation: { zoneName: "BBQ", start: SLOT_START, end: at(26 * 60) },
    });
  });

  it("evento repetido: no crea otro pago, comprobante ni solicitud de factura", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const held = await hold(zoneId);
    expect(await wompi(held.reference, at(5))).toBe(200);
    expect(await wompi(held.reference, at(6))).toBe(200);
    expect(await reservationPayments()).toHaveLength(1);
    expect(await rows("select id from invoice_requests")).toHaveLength(1);
    expect(await refunds()).toEqual([]);
  });

  it("monto distinto: el mismo tratamiento mismatch de hoy, y la reserva sigue apartada", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const held = await hold(zoneId);
    expect(await wompi(held.reference, at(5), { amount: PRICE - 1 })).toBe(200);
    expect(await reservationPayments()).toEqual([]);
    expect(await rows("select status from payment_intents")).toEqual([
      { status: "mismatch" },
    ]);
    expect(await openAlerts("mismatch")).toHaveLength(1);
    expect(await reservation(held.id)).toMatchObject({
      status: "awaiting_payment",
    });
  });

  it("pago rechazado y reintento: un intento nuevo que no alarga el apartado; cancelar mientras sigue vigente no cuesta", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const held = await hold(zoneId);
    expect(await wompi(held.reference, at(10), { status: "DECLINED" })).toBe(
      200,
    );
    expect(await reservation(held.id)).toMatchObject({
      status: "awaiting_payment",
    });

    const retry = await startReservationPayment(
      db,
      residentSession(),
      held.id,
      at(20),
      { newReference },
    );
    expect(retry.reference).not.toBe(held.reference);
    expect(retry.amount).toBe(PRICE);
    // Quedan 20 minutos de apartado (< 30 del checkout): el intento vence con él.
    expect(retry.expiresAt).toEqual(at(40));
    expect(await reservation(held.id)).toMatchObject({
      hold_until: "2026-12-18 15:40:00.000",
    });
    // Con menos de 5 minutos ya no se abre el pago.
    await expect(
      startReservationPayment(db, residentSession(), held.id, at(36), {
        newReference,
      }),
    ).rejects.toThrow(NO_TIME_TO_PAY);

    await cancelOwnReservation(db, residentSession(), held.id, at(21));
    expect(await reservation(held.id)).toMatchObject({ status: "cancelled" });
    expect(await refunds()).toEqual([]);
  });

  it("sin configuración de la pasarela, una zona con costo no se aparta (una gratis sí se reserva)", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const { id: freeZone } = await createZone(
      db,
      staff(),
      zoneInput({ name: "Salón", price: 0 }),
    );
    await expect(
      createReservation(db, residentSession(), slot(zoneId), NOW, {
        canCharge: false,
      }),
    ).rejects.toThrow(PAYMENT_UNAVAILABLE);
    expect(
      await createReservation(db, residentSession(), slot(freeZone), NOW, {
        canCharge: false,
      }),
    ).toMatchObject({ status: "confirmed" });
    expect(await rows("select id from payment_intents")).toEqual([]);
  });

  it("un lote solo tiene un apartado sin vencer por zona", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    await hold(zoneId);
    await expect(
      hold(zoneId, residentSession(), at(1), "14:00"),
    ).rejects.toThrow(ANOTHER_HOLD_MESSAGE);
    // Vencido el primero, puede apartar otro.
    expect(
      await hold(zoneId, residentSession(), at(41), "14:00"),
    ).toMatchObject({ status: "awaiting_payment" });
  });

  it("dos residentes intentan apartar el mismo horario a la vez: solo entra uno", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    await sql.exec(
      `insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P1}', '${L2}', '${R2}', 'owner')`,
    );
    const results = await Promise.allSettled([
      hold(zoneId),
      hold(zoneId, pedroSession({ lotId: L2 })),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(
      await rows(
        "select id from reservations where status = 'awaiting_payment'",
      ),
    ).toHaveLength(1);
  });
});

describe("pago tardío", () => {
  it("apartado vencido con el horario libre: se confirma", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const held = await hold(zoneId);
    expect(await wompi(held.reference, at(60))).toBe(200);
    expect(await reservation(held.id)).toMatchObject({ status: "confirmed" });
    expect(await refunds()).toEqual([]);
  });

  it("horario ocupado por otro lote: el pago se registra, la reserva se cancela con motivo y queda la devolución pendiente con alerta", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const held = await hold(zoneId);
    await sql.exec(
      `insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P1}', '${L2}', '${R2}', 'owner')`,
    );
    await hold(zoneId, pedroSession({ lotId: L2 }), at(41));
    expect(await wompi(held.reference, at(45))).toBe(200);
    expect(await reservationPayments()).toHaveLength(1);
    expect(await reservation(held.id)).toMatchObject({
      status: "cancelled",
      status_reason: LATE_PAYMENT_REASON,
    });
    expect(await refunds()).toMatchObject([
      { status: "pending", origin: "late_payment", amount: PRICE },
    ]);
    expect(await openAlerts("reservation_refund")).toHaveLength(1);
    // La factura se emite igual: entró dinero.
    expect(await rows("select id from invoice_requests")).toHaveLength(1);
  });

  it("zona cerrada por mantenimiento en ese horario: devolución pendiente", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const held = await hold(zoneId);
    await createClosure(
      db,
      staff(),
      closure(zoneId, "2026-12-19T09:00", "2026-12-19T13:00"),
      [],
      at(45),
    );
    expect(await wompi(held.reference, at(50))).toBe(200);
    expect(await reservation(held.id)).toMatchObject({
      status: "cancelled",
      status_reason: LATE_PAYMENT_REASON,
    });
    expect(await refunds()).toMatchObject([
      { status: "pending", origin: "late_payment" },
    ]);
  });

  it("la reserva ya empezó: devolución pendiente", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const held = await hold(zoneId);
    expect(
      await wompi(held.reference, new Date(SLOT_START.getTime() + 5 * MIN)),
    ).toBe(200);
    expect(await reservation(held.id)).toMatchObject({ status: "cancelled" });
    expect(await refunds()).toMatchObject([
      { status: "pending", origin: "late_payment" },
    ]);
  });

  it("ya cancelada por el residente: el pago se registra y se devuelve", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const held = await hold(zoneId);
    await cancelOwnReservation(db, residentSession(), held.id, at(2));
    expect(await wompi(held.reference, at(5))).toBe(200);
    expect(await reservationPayments()).toHaveLength(1);
    expect(await reservation(held.id)).toMatchObject({
      status: "cancelled",
      payment_id: null,
    });
    expect(await refunds()).toMatchObject([
      { status: "pending", origin: "late_payment" },
    ]);
  });

  it("segundo pago aprobado de la misma reserva: se registra con su propia devolución y la reserva no cambia", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const held = await hold(zoneId);
    // El primer intento venció en el portal y el residente abrió otro; Wompi aprueba los dos.
    const second = await startReservationPayment(
      db,
      residentSession(),
      held.id,
      at(31),
      { newReference },
    );
    expect(second.reference).not.toBe(held.reference);
    expect(await wompi(second.reference, at(32))).toBe(200);
    expect(await wompi(held.reference, at(33))).toBe(200);
    const paid = await reservationPayments();
    expect(paid).toHaveLength(2);
    expect(await reservation(held.id)).toMatchObject({
      status: "confirmed",
      payment_id: paid[0]?.id,
    });
    expect(await refunds()).toMatchObject([
      { status: "pending", origin: "extra_payment", payment_id: paid[1]?.id },
    ]);
    expect(await rows("select id from invoice_requests")).toHaveLength(2);
  });
});

describe("cuotas, mora y saldo a favor no cambian", () => {
  it("un lote con mora paga una reserva: su saldo, mora, imputaciones y saldo a favor siguen iguales", async () => {
    const before = await feeMoney();
    expect(before.total).toBe(TOTAL);
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const held = await hold(zoneId);
    expect(await feeMoney()).toEqual(before); // una reserva sin pagar no es deuda
    expect(await wompi(held.reference, at(5))).toBe(200);
    expect(await feeMoney()).toEqual(before);
  });

  it("sin el IBC del mes, en una zona que admite lotes en mora: se aparta y se paga igual", async () => {
    await sql.exec("delete from ibc_rates where month = '2026-12-01'");
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const held = await hold(zoneId);
    expect(await wompi(held.reference, at(5))).toBe(200);
    expect(await reservation(held.id)).toMatchObject({ status: "confirmed" });
    expect(await rows("select payment_id from payment_allocations")).toEqual(
      [],
    );
    expect(await rows("select id from lot_credits")).toEqual([]);
  });
});

describe("Pagos del panel", () => {
  it("el pago de la reserva suma en lo recaudado, aparte de cuotas, mora y saldo a favor, y los totales cuadran", async () => {
    await createPaymentIntent(
      db,
      residentSession(),
      { mode: "total", amount: TOTAL },
      { today: TODAY, now: NOW, newReference: () => "KP-FEES" },
    );
    expect(await wompi("KP-FEES", at(1), { amount: TOTAL })).toBe(200);
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const held = await hold(zoneId);
    expect(await wompi(held.reference, at(5))).toBe(200);

    const { rows: list, totals } = await listPaymentRecords(db, staff(), {
      from: "2026-12-01",
      to: TODAY,
      q: "",
      page: 1,
    });
    expect(totals).toMatchObject({
      count: 2,
      collected: TOTAL + PRICE,
      reservation: PRICE,
    });
    expect(
      totals.capital + totals.interest + totals.credit + totals.reservation,
    ).toBe(totals.collected);
    expect(list.find((r) => r.reference === held.reference)).toMatchObject({
      reservation: PRICE,
      zoneName: "BBQ",
      capital: 0,
      interest: 0,
      credit: 0,
    });
    expect(list.find((r) => r.reference === "KP-FEES")).toMatchObject({
      reservation: 0,
      zoneName: null,
    });
  });
});

describe("con aprobación", () => {
  it("se pide sin pagar; al aprobarla tiene 24 horas para pagar y el pago la confirma", async () => {
    const { id: zoneId } = await createZone(
      db,
      staff(),
      zoneInput({ requiresApproval: true }),
    );
    const created = await createReservation(
      db,
      residentSession(),
      slot(zoneId, "10:00", 120, "2026-12-22"),
      NOW,
      { newReference },
    );
    expect(created).toMatchObject({ status: "pending", intent: null });
    expect(await rows("select id from payment_intents")).toEqual([]);
    await decideReservation(db, staff(), created.id, "approve", null, at(60));
    expect(await reservation(created.id)).toMatchObject({
      status: "awaiting_payment",
      hold_until: "2026-12-19 16:00:00.000",
    });
    const intent = await startReservationPayment(
      db,
      residentSession(),
      created.id,
      at(70),
      { newReference },
    );
    expect(await wompi(intent.reference, at(75))).toBe(200);
    expect(await reservation(created.id)).toMatchObject({
      status: "confirmed",
    });
  });

  it("si no paga en 24 horas, vence y libera el horario", async () => {
    const { id: zoneId } = await createZone(
      db,
      staff(),
      zoneInput({ requiresApproval: true }),
    );
    const created = await createReservation(
      db,
      residentSession(),
      slot(zoneId, "10:00", 120, "2026-12-22"),
      NOW,
      { newReference },
    );
    await decideReservation(db, staff(), created.id, "approve", null, NOW);
    const mine = (
      await getPortalReservations(db, residentSession(), {}, at(24 * 60))
    ).mine[0];
    expect(mine).toMatchObject({ status: "payment_expired", canPay: false });
    await expect(
      startReservationPayment(db, residentSession(), created.id, at(24 * 60), {
        newReference,
      }),
    ).rejects.toThrow();
  });

  it("el plazo nunca pasa del inicio de la reserva", async () => {
    const { id: zoneId } = await createZone(
      db,
      staff(),
      zoneInput({ requiresApproval: true }),
    );
    const created = await createReservation(
      db,
      residentSession(),
      slot(zoneId, "16:00", 120, "2026-12-18"),
      NOW,
      { newReference },
    );
    await decideReservation(db, staff(), created.id, "approve", null, NOW);
    // Empieza a las 16:00 de Bogotá (21:00 UTC), seis horas después.
    expect(await reservation(created.id)).toMatchObject({
      hold_until: "2026-12-18 21:00:00.000",
    });
  });

  it("una solicitud rechazada nunca se ha cobrado", async () => {
    const { id: zoneId } = await createZone(
      db,
      staff(),
      zoneInput({ requiresApproval: true }),
    );
    const created = await createReservation(
      db,
      residentSession(),
      slot(zoneId),
      NOW,
      { newReference },
    );
    await decideReservation(
      db,
      staff(),
      created.id,
      "reject",
      "Fecha reservada para un evento",
      NOW,
    );
    expect(await rows("select id from payment_intents")).toEqual([]);
    expect(await refunds()).toEqual([]);
    await expect(
      startReservationPayment(db, residentSession(), created.id, at(1), {
        newReference,
      }),
    ).rejects.toThrow();
  });
});

/** Aparta y paga una reserva; devuelve su id y el del pago. */
async function paidReservation(
  zoneId: string,
  session = residentSession(),
  start = "10:00",
) {
  const held = await hold(zoneId, session, NOW, start);
  expect(await wompi(held.reference, at(5))).toBe(200);
  const [payment] = await rows<{ id: string }>(
    "select id from payments where intent_id = (select id from payment_intents where reference = ?)",
    [held.reference],
  );
  return {
    id: held.id,
    reference: held.reference,
    paymentId: payment?.id ?? "",
  };
}

describe("cancelar", () => {
  it("el residente cancela justo en el límite del plazo: devolución completa pendiente y alerta", async () => {
    const { id: zoneId } = await createZone(
      db,
      staff(),
      zoneInput({ cancelHoursBefore: 23 }),
    );
    const paid = await paidReservation(zoneId);
    // cancel_until = inicio − 23 h = NOW + 1 h.
    await cancelOwnReservation(db, residentSession(), paid.id, at(60));
    expect(await reservation(paid.id)).toMatchObject({ status: "cancelled" });
    expect(await refunds()).toMatchObject([
      {
        status: "pending",
        origin: "resident_cancelled",
        amount: PRICE,
        payment_id: paid.paymentId,
      },
    ]);
    expect(await openAlerts("reservation_refund")).toHaveLength(1);
    const mine = (
      await getPortalReservations(db, residentSession(), {}, at(61))
    ).mine[0];
    expect(mine?.refunds).toEqual([{ status: "pending", refundedOn: null }]);
  });

  it("después del plazo el residente no puede cancelar y no hay devolución", async () => {
    const { id: zoneId } = await createZone(
      db,
      staff(),
      zoneInput({ cancelHoursBefore: 23 }),
    );
    const paid = await paidReservation(zoneId);
    await expect(
      cancelOwnReservation(db, residentSession(), paid.id, at(61)),
    ).rejects.toThrow("Ya pasó el plazo");
    expect(await reservation(paid.id)).toMatchObject({ status: "confirmed" });
    expect(await refunds()).toEqual([]);
  });

  it("la administración cancela fuera de plazo: se devuelve todo", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const paid = await paidReservation(zoneId);
    await decideReservation(
      db,
      staff(),
      paid.id,
      "cancel",
      "Evento de la administración",
      at(23 * 60),
    );
    expect(await refunds()).toMatchObject([
      { status: "pending", origin: "staff_cancelled", amount: PRICE },
    ]);
  });

  it("mantenimiento con varias reservas pagadas y una gratis: cuenta las devoluciones, las crea y cancela todo en la misma transacción", async () => {
    const { id: zoneId } = await createZone(
      db,
      staff(),
      zoneInput({ maxFuturePerLot: 5 }),
    );
    const { id: freeZone } = await createZone(
      db,
      staff(),
      zoneInput({ name: "Salón", price: 0 }),
    );
    const first = await paidReservation(zoneId, residentSession(), "10:00");
    await sql.exec(
      `insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P1}', '${L2}', '${R2}', 'owner')`,
    );
    const second = await paidReservation(
      zoneId,
      pedroSession({ lotId: L2 }),
      "14:00",
    );
    const free = await createReservation(
      db,
      residentSession(),
      slot(freeZone),
      NOW,
    );
    // Un apartado sin pagar también se cancela, sin devolución.
    const unpaid = await hold(zoneId, residentSession(), at(6), "18:00");

    const input = closure(zoneId, "2026-12-19T08:00", "2026-12-19T22:00");
    const conflicts = await reviewClosure(db, staff(), input, at(10));
    expect(conflicts.map((c) => c.refund).sort()).toEqual([0, PRICE, PRICE]);
    const result = await createClosure(
      db,
      staff(),
      input,
      conflicts.map((c) => c.id),
      at(10),
    );
    expect(result).toMatchObject({
      cancelled: 3,
      refunds: 2,
      refundTotal: 2 * PRICE,
    });
    expect(await refunds()).toMatchObject([
      { origin: "maintenance", reservation_id: first.id },
      { origin: "maintenance", reservation_id: second.id },
    ]);
    expect(await reservation(unpaid.id)).toMatchObject({ status: "cancelled" });
    // La zona gratis no se cerró.
    expect(await reservation(free.id)).toMatchObject({ status: "confirmed" });
  });
});

describe("devolución", () => {
  async function pendingRefund() {
    await insertVatRate(sql);
    await insertRange(sql, {
      prefix: "SETP",
      from: 990_000_000,
      to: 995_000_000,
      validFrom: "2019-01-19",
      validTo: "2030-01-19",
    });
    await storeResidentDocument(sql);
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const paid = await paidReservation(zoneId);
    await cancelOwnReservation(db, residentSession(), paid.id, at(10));
    const [refund] = await refunds();
    if (!refund) throw new Error("Debería haber una devolución pendiente.");
    return { ...paid, refundId: refund.id };
  }

  const record = (
    refundId: string,
    session = staff(),
    refundedOn = TODAY,
    now = at(60),
  ) =>
    recordReservationRefund(
      db,
      session,
      { refundId, refundedOn, method: "bank_transfer", reference: "TR-991" },
      now,
    );

  it("se registra una sola vez: cierra la alerta, deja la nota crédito y el portal muestra «Devuelta el …»", async () => {
    const { id, refundId } = await pendingRefund();
    const { creditNoteRequestId } = await record(refundId);
    expect(await refunds()).toMatchObject([{ status: "done" }]);
    expect(await openAlerts("reservation_refund")).toEqual([]);
    expect(
      await rows(
        "select id, origin, reservation_refund_id from credit_note_requests",
      ),
    ).toEqual([
      {
        id: creditNoteRequestId,
        origin: "reservation_refund",
        reservation_refund_id: refundId,
      },
    ]);
    await expect(record(refundId)).rejects.toThrow();
    expect(await rows("select id from credit_note_requests")).toHaveLength(1);
    const mine = (
      await getPortalReservations(db, residentSession(), {}, at(61))
    ).mine.find((r) => r.id === id);
    expect(mine?.refunds).toEqual([{ status: "done", refundedOn: TODAY }]);
    const audit = await rows<{ action: string }>(
      "select action from audit_log where entity_type = 'reservation_refund' order by created_at",
    );
    expect(audit.map((a) => a.action)).toEqual([
      "reservation_refund.created",
      "reservation_refund.recorded",
    ]);
  });

  it("fecha futura o anterior al pago: rechazada", async () => {
    const { refundId } = await pendingRefund();
    await expect(record(refundId, staff(), "2026-12-19")).rejects.toThrow();
    await expect(record(refundId, staff(), "2026-12-17")).rejects.toThrow();
    expect(await refunds()).toMatchObject([{ status: "pending" }]);
  });

  it("permisos: superadmin y admin registran; consejo y contador solo ven", async () => {
    const { refundId } = await pendingRefund();
    for (const role of ["consejo", "contador"] as const) {
      await expect(record(refundId, staff(role))).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      expect(await listReservationRefunds(db, staff(role))).toHaveLength(1);
    }
    await expect(
      listReservationRefunds(db, staff("admin", { projectId: P2 })),
    ).resolves.toEqual([]);
    await expect(
      record(refundId, staff("admin", { projectId: P2 })),
    ).rejects.toThrow();
    await record(refundId, staff("superadmin"));
  });

  it("factura de una línea (base + IVA = valor) y nota crédito por el total exacto, cuando la factura está aceptada", async () => {
    const { paymentId, refundId } = await pendingRefund();
    const requestId = await invoiceRequestIdOf(sql, paymentId);
    const { invoiceId } = await processInvoiceRequest(db, requestId, {
      issuer: TEST_ISSUER,
      piiKeyring: TEST_PII_KEYRING,
      now: at(30),
    });
    const lines = await rows<{
      concept: string;
      base: number;
      vat: number;
      total: number;
      fee_id: string | null;
      description: string;
    }>(
      "select concept, base, vat, total, fee_id, description from invoice_lines where invoice_id = ?",
      [invoiceId],
    );
    expect(lines).toEqual([
      {
        concept: "reservation",
        base: 42_017,
        vat: 7_983,
        total: PRICE,
        fee_id: null,
        description: "Reserva de zona común · BBQ · 19 de dic de 2026",
      },
    ]);
    // Sin doble facturación: la misma solicitud no crea otra factura.
    await processInvoiceRequest(db, requestId, {
      issuer: TEST_ISSUER,
      piiKeyring: TEST_PII_KEYRING,
      now: at(31),
    });
    expect(await rows("select id from invoices")).toHaveLength(1);
    // La rebaja manual no se ofrece para la factura de una reserva.
    await sql.query(
      "update invoices set cufe = repeat('a', 96), issue_date = '2026-12-18', issued_at = '2026-12-18 15:30:00.000', dian_status = 'accepted' where id = ?",
      [invoiceId],
    );
    const [line] = await rows<{ id: string }>(
      "select id from invoice_lines where invoice_id = ?",
      [invoiceId],
    );
    await expect(
      issueManualCreditNote(
        db,
        staff(),
        {
          invoiceId,
          reason: "Rebaja de la reserva",
          lines: [{ invoiceLineId: line?.id ?? "", amount: 1_000 }],
        },
        at(40),
      ),
    ).rejects.toThrow(RESERVATION_INVOICE_WITHOUT_REBATE);
    expect(await rows("select id from credit_note_requests")).toEqual([]);

    const { creditNoteRequestId } = await record(refundId);
    expect(
      await processCreditNoteRequest(db, creditNoteRequestId, {
        issuer: TEST_ISSUER,
        now: at(61),
      }),
    ).toMatchObject({ status: "done", created: true });
    expect(
      await rows(
        "select origin, correction_code, subtotal, vat, total from credit_notes",
      ),
    ).toEqual([
      {
        origin: "reservation_refund",
        correction_code: "2",
        subtotal: 42_017,
        vat: 7_983,
        total: PRICE,
      },
    ]);
    // Idempotente por devolución.
    expect(
      await processCreditNoteRequest(db, creditNoteRequestId, {
        issuer: TEST_ISSUER,
        now: at(62),
      }),
    ).toMatchObject({ status: "done", created: false });
  });

  it("la nota crédito espera a que la factura esté aceptada", async () => {
    const { paymentId, refundId } = await pendingRefund();
    await processInvoiceRequest(db, await invoiceRequestIdOf(sql, paymentId), {
      issuer: TEST_ISSUER,
      piiKeyring: TEST_PII_KEYRING,
      now: at(30),
    });
    const { creditNoteRequestId } = await record(refundId);
    expect(
      await processCreditNoteRequest(db, creditNoteRequestId, {
        issuer: TEST_ISSUER,
        now: at(61),
      }),
    ).toMatchObject({ status: "waiting" });
  });
});

describe("reversión del pago por Wompi", () => {
  it("sin devolución: ajuste, nota crédito pedida, alerta; la reserva que no ha empezado se cancela y no nace deuda", async () => {
    const before = await feeMoney();
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const paid = await paidReservation(zoneId);
    expect(await voidPayment(paid.reference, at(60))).toBe("reversed");
    expect(
      await rows(
        "select kind, amount, reversed_interest, reversed_capital, reversed_credit, reversed_reservation from adjustments",
      ),
    ).toEqual([
      {
        kind: "payment_reversal",
        amount: PRICE,
        reversed_interest: 0,
        reversed_capital: 0,
        reversed_credit: 0,
        reversed_reservation: PRICE,
      },
    ]);
    expect(await reservation(paid.id)).toMatchObject({
      status: "cancelled",
      status_reason: REVERSED_PAYMENT_REASON,
    });
    expect(await rows("select origin from credit_note_requests")).toEqual([
      { origin: "payment_reversal" },
    ]);
    expect(await openAlerts("reversal")).toHaveLength(1);
    expect(await feeMoney()).toEqual(before);
    // Repetida: no hace nada.
    expect(await voidPayment(paid.reference, at(61))).toBe("duplicate");
  });

  it("con una devolución pendiente: pasa a not_needed (el dinero ya volvió por la pasarela)", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const paid = await paidReservation(zoneId);
    await cancelOwnReservation(db, residentSession(), paid.id, at(10));
    expect(await voidPayment(paid.reference, at(60))).toBe("reversed");
    expect(await refunds()).toMatchObject([{ status: "not_needed" }]);
    expect(await rows("select origin from credit_note_requests")).toEqual([
      { origin: "payment_reversal" },
    ]);
  });

  it("con la devolución ya registrada: no pide otra nota crédito y la alerta avisa que el dinero pudo devolverse dos veces", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const paid = await paidReservation(zoneId);
    await cancelOwnReservation(db, residentSession(), paid.id, at(10));
    const [refund] = await refunds();
    await recordReservationRefund(
      db,
      staff(),
      {
        refundId: refund?.id,
        refundedOn: TODAY,
        method: "other",
        reference: "",
      },
      at(20),
    );
    expect(await voidPayment(paid.reference, at(60))).toBe("reversed");
    expect(await refunds()).toMatchObject([{ status: "done" }]);
    expect(await rows("select origin from credit_note_requests")).toEqual([
      { origin: "reservation_refund" },
    ]);
    const [alert] = await openAlerts("reversal");
    expect(alert?.reason).toContain("pudo devolverse dos veces");
  });
});

describe("precio, aislamiento y bloqueo de la sección", () => {
  it("el cambio de precio no afecta a las reservas hechas", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const held = await hold(zoneId);
    await updateZone(db, staff(), zoneId, zoneInput({ price: 90_000 }));
    expect(await reservation(held.id)).toMatchObject({ price: PRICE });
    const retry = await startReservationPayment(
      db,
      residentSession(),
      held.id,
      at(31),
      { newReference },
    );
    expect(retry.amount).toBe(PRICE);
    expect(await wompi(retry.reference, at(32))).toBe(200);
    expect(await reservationPayments()).toMatchObject([{ amount: PRICE }]);
  });

  it("aislamiento: otro lote u otro proyecto no paga ni cancela la reserva ajena", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const held = await hold(zoneId);
    await sql.exec(
      `insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P1}', '${L2}', '${R2}', 'owner')`,
    );
    await expect(
      startReservationPayment(db, pedroSession({ lotId: L2 }), held.id, at(1), {
        newReference,
      }),
    ).rejects.toThrow("La reserva no existe.");
    await expect(
      cancelOwnReservation(db, pedroSession({ lotId: L2 }), held.id, at(1)),
    ).rejects.toThrow("La reserva no existe.");
    await expect(
      startReservationPayment(
        db,
        residentSession({ projectId: P2, lotId: L3 }),
        held.id,
        at(1),
        { newReference },
      ),
    ).rejects.toThrow("La reserva no existe.");
    expect(
      (await getPortalReservations(db, pedroSession({ lotId: L2 }), {}, at(1)))
        .mine,
    ).toEqual([]);
    await expect(
      listReservationRefunds(db, staff("admin", { projectId: P2 })),
    ).resolves.toEqual([]);
  });

  it("el webhook procesa el pago aunque la sección esté bloqueada", async () => {
    const { id: zoneId } = await createZone(db, staff(), zoneInput());
    const held = await hold(zoneId);
    // En las pruebas la sección está bloqueada (coming_soon, fuera de la vista previa local).
    expect(() => assertSectionAvailable("portal", "reservas")).toThrow(
      SectionUnavailableError,
    );
    expect(() => assertSectionAvailable("admin", "reservas")).toThrow(
      SectionUnavailableError,
    );
    expect(await wompi(held.reference, at(5))).toBe(200);
    expect(await reservation(held.id)).toMatchObject({ status: "confirmed" });
  });
});
