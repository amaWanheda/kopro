import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN,
  DIC,
  L1,
  L2,
  NOV,
  NOW,
  OCT,
  P1,
  P2,
  R1,
  handOverL1ToPedro,
  pedroSession,
  residentSession,
  seedPaymentsFixture,
  TODAY,
  TOTAL,
} from "@/test/payments-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";

import type { ResidentSession } from "../auth/resident-session";
import type { Db } from "../auth/types";
import { UserError } from "../errors";
import { ForbiddenError } from "../session";

import { createPaymentIntent, newPaymentReference, paymentAmount } from "./intents";
import { BALANCE_UNAVAILABLE, getResidentBalance } from "./lot-fees";

const shared = sharedTestDb();

let sql: TestSql;
let db: Db;

const session = residentSession;
const deps = { today: TODAY, now: NOW, newReference: () => "KP-TEST1" };

const count = async (table: string) =>
  (await sql.query<{ n: number }>(`select count(*) as n from ${table}`)).rows[0]?.n;

const noWrites = async () => {
  expect(await count("payment_intents")).toBe(0);
  expect(await count("payment_intent_allocations")).toBe(0);
  expect(await count("audit_log")).toBe(0);
};

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
});

/** Pago registrado con su imputación real, como lo hará el webhook. */
async function registerPayment(n: number, paidAt: string, lines: { fee: string; interest: number; capital: number }[]) {
  const intent = `50000000-0000-4000-8000-00000000000${n}`;
  const payment = `60000000-0000-4000-8000-00000000000${n}`;
  const amount = lines.reduce((s, l) => s + l.interest + l.capital, 0);
  // MariaDB no acepta `T...Z` en datetime: misma hora UTC como `YYYY-MM-DD HH:MM:SS`.
  const at = paidAt.replace("T", " ").replace("Z", "");
  await sql.exec(`
    insert into payment_intents (id, project_id, lot_id, resident_id, provider, reference, amount, status, provider_transaction_id, finalized_at, created_at, expires_at)
      values ('${intent}', '${P1}', '${L1}', '${R1}', 'wompi', 'KP-PAID${n}', ${amount}, 'approved', 'tx-${n}', '${at}', '${at}', '${at}' + interval 30 minute);
    insert into payments (id, project_id, lot_id, intent_id, provider, provider_transaction_id, payment_method, amount, paid_at)
      values ('${payment}', '${P1}', '${L1}', '${intent}', 'wompi', 'tx-${n}', 'PSE', ${amount}, '${at}');
    ${lines
      .map(
        (l) => `insert into payment_allocations (project_id, lot_id, payment_id, fee_id, interest, capital)
          values ('${P1}', '${L1}', '${payment}', '${l.fee}', ${l.interest}, ${l.capital});`,
      )
      .join("\n")}
  `);
}

describe("getResidentBalance", () => {
  it("capital y mora por cuota a hoy, de la más antigua, solo del lote de la sesión", async () => {
    const balance = await getResidentBalance(db, session(), TODAY);
    expect(balance.fees.map((f) => [f.feeId, f.capital, f.interest])).toEqual([
      [OCT, 348_000, 16_600],
      [NOV, 348_000, 10_002],
      [DIC, 348_000, 3_618],
    ]);
    expect(balance).toMatchObject({ asOf: TODAY, capital: 1_044_000, interest: 30_220, total: TOTAL, minPartialPayment: 50_000 });
  });

  it("descuenta la imputación real de los pagos registrados (no los intentos)", async () => {
    await createPaymentIntent(db, session(), { mode: "total" }, deps);
    await registerPayment(1, "2026-10-03T15:00:00Z", [{ fee: OCT, interest: 0, capital: 348_000 }]);
    const balance = await getResidentBalance(db, session(), TODAY);
    expect(balance.fees.map((f) => f.feeId)).toEqual([NOV, DIC]);
  });

  it("la fecha del pago es la de Bogotá: el 5 a las 10 p. m. sigue siendo día de gracia", async () => {
    // 2026-12-06T03:00Z es el 5 de diciembre a las 10 p. m. en Bogotá.
    await registerPayment(1, "2026-12-06T03:00:00Z", [{ fee: DIC, interest: 0, capital: 348_000 }]);
    const balance = await getResidentBalance(db, session(), TODAY);
    expect(balance.fees.map((f) => f.feeId)).toEqual([OCT, NOV]);
  });

  it("los ajustes de la cuota cambian su capital; las extraordinarias no causan mora", async () => {
    await sql.exec(`
      insert into adjustments (id, project_id, lot_id, amount, reason, fee_id, created_by)
        values (uuid(), '${P1}', '${L1}', -48000, 'Valor anterior', '${DIC}', '${ADMIN}');
      insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by)
        values (uuid(), '${P1}', '${L1}', '2026-11-01', 'extraordinary', 120000, 'Acta 13', '${ADMIN}');
    `);
    const balance = await getResidentBalance(db, session(), TODAY);
    expect(balance.fees.map((f) => [f.period, f.kind, f.capital, f.interest > 0])).toEqual([
      ["2026-10-01", "ordinary", 348_000, true],
      ["2026-11-01", "ordinary", 348_000, true],
      ["2026-11-01", "extraordinary", 120_000, false],
      ["2026-12-01", "ordinary", 300_000, true],
    ]);
  });

  it("si falta el IBC de un mes o la tasa del proyecto, no supone: mensaje para el residente", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await sql.exec(`delete from ibc_rates where month = '2026-11-01'`);
    await expect(getResidentBalance(db, session(), TODAY)).rejects.toThrow(BALANCE_UNAVAILABLE);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("2026-11"));

    await sql.exec(`insert into ibc_rates (month, rate_pct, recorded_by) values ('2026-11-01', 17.5, '${ADMIN}');
      update projects set late_interest_rate_pct = null where id = '${P1}'`);
    await expect(getResidentBalance(db, session(), TODAY)).rejects.toThrow(BALANCE_UNAVAILABLE);
    // Sin cuotas fuera de la gracia, no hace falta la tasa: solo capital, y solo
    // de la cuota visible (octubre); noviembre y diciembre aún no se muestran.
    expect(await getResidentBalance(db, session(), "2026-10-04")).toMatchObject({ interest: 0, total: 348_000 });
  });

});

describe("paymentAmount", () => {
  const balance = { total: 100_000, minPartialPayment: 20_000 };

  it("total o abono entre el mínimo y el total", () => {
    expect(paymentAmount({ mode: "total" }, balance)).toBe(100_000);
    expect(paymentAmount({ mode: "partial", amount: 20_000 }, balance)).toBe(20_000);
    expect(paymentAmount({ mode: "partial", amount: 100_000 }, balance)).toBe(100_000);
  });

  it("rechaza abonos bajo el mínimo o sobre el saldo", () => {
    expect(() => paymentAmount({ mode: "partial", amount: 19_999 }, balance)).toThrow("El abono mínimo es de $20.000.");
    expect(() => paymentAmount({ mode: "partial", amount: 100_001 }, balance)).toThrow(
      "El abono no puede superar tu saldo de $100.000.",
    );
  });

  it("si el saldo es menor que el mínimo, se puede abonar justo el saldo", () => {
    expect(paymentAmount({ mode: "partial", amount: 5_000 }, { total: 5_000, minPartialPayment: 20_000 })).toBe(5_000);
  });

  it("sin mínimo configurado solo se paga el total; sin saldo, nada", () => {
    expect(() => paymentAmount({ mode: "partial", amount: 50_000 }, { total: 100_000, minPartialPayment: null })).toThrow(
      "solo se puede pagar el total",
    );
    expect(() => paymentAmount({ mode: "total" }, { total: 0, minPartialPayment: 1 })).toThrow(UserError);
  });
});

describe("createPaymentIntent", () => {
  it("por adelantado: solo la siguiente cuota no visible, por su valor sin mora; saltarse un mes se rechaza", async () => {
    await registerPayment(1, "2026-10-03T15:00:00Z", [{ fee: OCT, interest: 0, capital: 348_000 }]);
    await registerPayment(2, "2026-11-03T15:00:00Z", [{ fee: NOV, interest: 0, capital: 348_000 }]);
    await registerPayment(3, "2026-12-03T15:00:00Z", [{ fee: DIC, interest: 0, capital: 348_000 }]);
    const { rows } = await sql.query<{ id: string; period: string }>(`
      insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by)
        values (uuid(), '${P1}', '${L1}', '2027-01-01', 'ordinary', 300000, 'Acta 14', '${ADMIN}'),
               (uuid(), '${P1}', '${L1}', '2027-02-01', 'ordinary', 300000, 'Acta 14', '${ADMIN}')
        returning id, cast(period as char) as period`);
    const jan = rows.find((r) => r.period === "2027-01-01")!.id;
    const feb = rows.find((r) => r.period === "2027-02-01")!.id;

    // El 18 de diciembre la de enero aún no es visible (aparece el 27): no hay saldo, se ofrece adelantarla.
    const balance = await getResidentBalance(db, session(), TODAY);
    expect(balance).toMatchObject({ fees: [], total: 0, advance: { feeId: jan, amount: 300_000 } });

    await expect(createPaymentIntent(db, session(), { mode: "advance", feeId: feb }, deps)).rejects.toThrow(
      "Solo puedes adelantar la siguiente cuota",
    );
    expect(await count("payment_intents")).toBe(3);
    await expect(createPaymentIntent(db, session(), { mode: "total" }, deps)).rejects.toThrow("No tienes saldo pendiente");

    const intent = await createPaymentIntent(db, session(), { mode: "advance", feeId: jan }, deps);
    expect(intent).toMatchObject({
      amount: 300_000,
      allocation: [{ feeId: jan, period: "2027-01-01", interest: 0, capital: 300_000 }],
      reused: false,
    });
  });

  it("no acepta adelantar mientras haya cuotas visibles pendientes", async () => {
    await expect(createPaymentIntent(db, session(), { mode: "advance", feeId: DIC }, deps)).rejects.toThrow(
      "Primero paga tus cuotas pendientes",
    );
    await noWrites();
  });

  it("pago total: monto calculado en el servidor e imputación prevista por cuota, sin crear un pago", async () => {
    const intent = await createPaymentIntent(db, session(), { mode: "total" }, deps);
    expect(intent).toEqual({
      id: expect.any(String),
      reference: "KP-TEST1",
      amount: TOTAL,
      allocation: [
        { feeId: OCT, period: "2026-10-01", interest: 16_600, capital: 348_000 },
        { feeId: NOV, period: "2026-11-01", interest: 10_002, capital: 348_000 },
        { feeId: DIC, period: "2026-12-01", interest: 3_618, capital: 348_000 },
      ],
      expiresAt: new Date("2026-12-18T15:30:00.000Z"),
      reused: false,
    });
    expect((await sql.query(`select * from payment_intents`)).rows[0]).toMatchObject({
      project_id: P1,
      lot_id: L1,
      resident_id: R1,
      reference: "KP-TEST1",
      amount: TOTAL,
      status: "pending",
      created_at: NOW,
      expires_at: new Date(NOW.getTime() + 30 * 60_000),
    });
    const planned = await sql.query(`select fee_id, interest, capital from payment_intent_allocations order by fee_id`);
    expect(planned.rows).toEqual([
      { fee_id: OCT, interest: 16_600, capital: 348_000 },
      { fee_id: NOV, interest: 10_002, capital: 348_000 },
      { fee_id: DIC, interest: 3_618, capital: 348_000 },
    ]);
    expect(await count("payments")).toBe(0);
    expect(await count("payment_allocations")).toBe(0);
  });

  it("abono parcial: primero toda la mora y luego capital, desde la más antigua", async () => {
    // 400.000 − 30.220 de mora = 369.780 a capital: octubre completo y 21.780 de noviembre.
    const intent = await createPaymentIntent(db, session(), { mode: "partial", amount: 400_000 }, deps);
    expect(intent.amount).toBe(400_000);
    expect(intent.allocation).toEqual([
      { feeId: OCT, period: "2026-10-01", interest: 16_600, capital: 348_000 },
      { feeId: NOV, period: "2026-11-01", interest: 10_002, capital: 21_780 },
      { feeId: DIC, period: "2026-12-01", interest: 3_618, capital: 0 },
    ]);
  });

  it("abono que cubre la mora total y algo de capital; uno que no alcanza la mora de la más antigua", async () => {
    const intent = await createPaymentIntent(db, session(), { mode: "partial", amount: 50_000 }, deps);
    expect(intent.allocation).toEqual([
      { feeId: OCT, period: "2026-10-01", interest: 16_600, capital: 19_780 },
      { feeId: NOV, period: "2026-11-01", interest: 10_002, capital: 0 },
      { feeId: DIC, period: "2026-12-01", interest: 3_618, capital: 0 },
    ]);
    await sql.exec(`update projects set min_partial_payment = 10000 where id = '${P1}'`);
    const small = await createPaymentIntent(db, session(), { mode: "partial", amount: 10_000 }, { today: TODAY, now: NOW });
    expect(small.allocation).toEqual([{ feeId: OCT, period: "2026-10-01", interest: 10_000, capital: 0 }]);
  });

  it("registra la creación en audit_log con la imputación prevista, sin datos personales", async () => {
    const intent = await createPaymentIntent(db, session(), { mode: "partial", amount: 50_000 }, deps);
    const rows = (await sql.query<Record<string, unknown>>(`select * from audit_log`)).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      project_id: P1,
      actor_type: "resident",
      actor_user_id: null,
      actor_resident_id: R1,
      action: "payment_intent.created",
      entity_type: "payment_intent",
      entity_id: intent.id,
      after: {
        reference: "KP-TEST1",
        amount: 50_000,
        mode: "partial",
        status: "pending",
        balanceAsOf: TODAY,
        plannedAllocation: [
          { feeId: OCT, period: "2026-10-01", interest: 16_600, capital: 19_780 },
          { feeId: NOV, period: "2026-11-01", interest: 10_002, capital: 0 },
          { feeId: DIC, period: "2026-12-01", interest: 3_618, capital: 0 },
        ],
      },
    });
    const text = JSON.stringify(rows[0]);
    expect(text).not.toContain("4050");
    expect(text).not.toContain("Laura");
  });

  it("en modo total ignora cualquier monto, proyecto o lote que llegue en la entrada", async () => {
    const intent = await createPaymentIntent(db, session(), { mode: "total", amount: 1, projectId: P2, lotId: L2 }, deps);
    expect(intent.amount).toBe(TOTAL);
    const row = (await sql.query(`select project_id, lot_id from payment_intents`)).rows[0];
    expect(row).toEqual({ project_id: P1, lot_id: L1 });
  });

  it.each([
    [{}],
    [{ mode: "partial" }],
    [{ mode: "partial", amount: "50000" }],
    [{ mode: "partial", amount: 50_000.5 }],
    [{ mode: "partial", amount: 0 }],
    [{ mode: "partial", amount: 49_999 }],
    [{ mode: "partial", amount: TOTAL + 1 }],
    [{ mode: "fees", feeIds: [OCT] }],
    [null],
  ])("rechaza la entrada %j sin escribir nada", async (input) => {
    await expect(createPaymentIntent(db, session(), input, deps)).rejects.toThrow();
    await noWrites();
  });

  it("sin saldo pendiente no crea intentos", async () => {
    await registerPayment(1, "2026-10-03T15:00:00Z", [{ fee: OCT, interest: 0, capital: 348_000 }]);
    await registerPayment(2, "2026-11-03T15:00:00Z", [{ fee: NOV, interest: 0, capital: 348_000 }]);
    await registerPayment(3, "2026-12-03T15:00:00Z", [{ fee: DIC, interest: 0, capital: 348_000 }]);
    await expect(createPaymentIntent(db, session(), { mode: "total" }, deps)).rejects.toThrow(
      "No tienes saldo pendiente por pagar.",
    );
  });

  it("si no se puede liquidar la mora, no crea el intento", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await sql.exec(`delete from ibc_rates where month = '2026-12-01'`);
    await expect(createPaymentIntent(db, session(), { mode: "total" }, deps)).rejects.toThrow(BALANCE_UNAVAILABLE);
    await noWrites();
  });

  it("no crea intentos si el residente ya no está asociado al lote", async () => {
    await expect(createPaymentIntent(db, session({ lotId: L2 }), { mode: "total" }, deps)).rejects.toThrow(ForbiddenError);
    await noWrites();
  });


  it("solo la usa un residente", async () => {
    const staff = { ...session(), role: "admin" } as unknown as ResidentSession;
    await expect(createPaymentIntent(db, staff, { mode: "total" }, deps)).rejects.toThrow(ForbiddenError);
  });

  it("si falla la bitácora, no queda ni el intento ni su imputación (misma transacción)", async () => {
    // La bitácora falla (la base se comparte en el archivo: un trigger en vez de borrar la tabla).
    await sql.exec(
      `create trigger audit_log_fail before insert on audit_log for each row signal sqlstate '45000' set message_text = 'falla'`,
    );
    try {
      await expect(createPaymentIntent(db, session(), { mode: "total" }, deps)).rejects.toThrow();
    } finally {
      await sql.exec(`drop trigger audit_log_fail`);
    }
    await noWrites();
  });
});

describe("createPaymentIntent sin duplicados", () => {
  const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);
  const intents = async () =>
    (await sql.query<{ reference: string; amount: number }>(`select reference, amount from payment_intents order by created_at, reference`))
      .rows;

  it("reutiliza el intento vigente del mismo residente con el mismo monto e imputación", async () => {
    const first = await createPaymentIntent(db, session(), { mode: "total" }, deps);
    const again = await createPaymentIntent(db, session(), { mode: "total" }, { ...deps, now: minutes(5), newReference: () => "KP-OTRO" });
    expect(again).toEqual({ ...first, reused: true });
    expect(await intents()).toEqual([{ reference: "KP-TEST1", amount: TOTAL }]);
    // Reutilizar no es una acción nueva sobre dinero: una sola entrada en la bitácora.
    expect(await count("audit_log")).toBe(1);
  });

  it("con otro monto crea otro intento; el anterior vence solo", async () => {
    await createPaymentIntent(db, session(), { mode: "total" }, deps);
    await createPaymentIntent(db, session(), { mode: "partial", amount: 400_000 }, { ...deps, newReference: () => "KP-TEST2" });
    expect(await intents()).toEqual([
      { reference: "KP-TEST1", amount: TOTAL },
      { reference: "KP-TEST2", amount: 400_000 },
    ]);
  });

  it("no reutiliza un intento al que le quedan menos de 10 minutos ni uno vencido", async () => {
    await createPaymentIntent(db, session(), { mode: "total" }, deps);
    const late = await createPaymentIntent(db, session(), { mode: "total" }, { ...deps, now: minutes(21), newReference: () => "KP-TEST2" });
    expect(late).toMatchObject({ reference: "KP-TEST2", reused: false, expiresAt: minutes(51) });
    const after = await createPaymentIntent(db, session(), { mode: "total" }, { ...deps, now: minutes(90), newReference: () => "KP-TEST3" });
    expect(after.reused).toBe(false);
    expect(await count("payment_intents")).toBe(3);
  });

  it("la vigencia y el margen de reutilización son parámetros del proyecto", async () => {
    await sql.exec(`update projects set checkout_ttl_minutes = 60, checkout_reuse_margin_minutes = 45 where id = '${P1}'`);
    const first = await createPaymentIntent(db, session(), { mode: "total" }, deps);
    expect(first.expiresAt).toEqual(minutes(60));
    // A los 10 minutos le quedan 50 (≥ 45): se reutiliza. A los 20 le quedan 40: no.
    expect((await createPaymentIntent(db, session(), { mode: "total" }, { ...deps, now: minutes(10) })).reused).toBe(true);
    const later = await createPaymentIntent(db, session(), { mode: "total" }, { ...deps, now: minutes(20), newReference: () => "KP-TEST2" });
    expect(later).toMatchObject({ reused: false, expiresAt: minutes(80) });
  });

  it("no reutiliza un intento con una transacción conocida en Wompi, aunque siga pendiente", async () => {
    await createPaymentIntent(db, session(), { mode: "total" }, deps);
    await sql.exec(`update payment_intents set provider_transaction_id = 'tx-pendiente' where reference = 'KP-TEST1'`);
    const next = await createPaymentIntent(db, session(), { mode: "total" }, { ...deps, newReference: () => "KP-TEST2" });
    expect(next).toMatchObject({ reference: "KP-TEST2", reused: false });
  });

  it("no reutiliza un intento que ya tiene estado final", async () => {
    await createPaymentIntent(db, session(), { mode: "total" }, deps);
    await sql.exec(`update payment_intents set status = 'declined', finalized_at = utc_timestamp(3) where reference = 'KP-TEST1'`);
    const next = await createPaymentIntent(db, session(), { mode: "total" }, { ...deps, newReference: () => "KP-TEST2" });
    expect(next).toMatchObject({ reference: "KP-TEST2", reused: false });
  });

  it("si cambió la imputación (otro día, otra mora), no reutiliza aunque el monto sea igual", async () => {
    await createPaymentIntent(db, session(), { mode: "partial", amount: 400_000 }, deps);
    const next = await createPaymentIntent(
      db,
      session(),
      { mode: "partial", amount: 400_000 },
      { today: "2026-12-19", now: minutes(5), newReference: () => "KP-TEST2" },
    );
    expect(next.reused).toBe(false);
    expect(next.allocation[0]?.interest).toBeGreaterThan(16_600);
  });

  it("nunca reutiliza el intento de otro residente del mismo lote", async () => {
    await createPaymentIntent(db, session(), { mode: "total" }, deps);
    // El lote cambia de residente: el intento de Laura sigue vivo, pero no es de Pedro.
    await handOverL1ToPedro(sql);
    const pedro = await createPaymentIntent(db, pedroSession(), { mode: "total" }, { ...deps, newReference: () => "KP-PEDRO" });
    expect(pedro).toMatchObject({ reference: "KP-PEDRO", reused: false });
    const owners = await sql.query<{ reference: string }>(`select reference from payment_intents order by reference`);
    expect(owners.rows.map((r) => r.reference)).toEqual(["KP-PEDRO", "KP-TEST1"]);
  });

  it("dos clics a la vez dejan un solo intento", async () => {
    const both = await Promise.all([
      createPaymentIntent(db, session(), { mode: "total" }, deps),
      createPaymentIntent(db, session(), { mode: "total" }, { ...deps, newReference: () => "KP-TEST2" }),
    ]);
    expect(new Set(both.map((i) => i.reference)).size).toBe(1);
    expect(await count("payment_intents")).toBe(1);
  });
});

describe("newPaymentReference", () => {
  it("genera referencias únicas que acepta Wompi y la base", () => {
    const refs = new Set(Array.from({ length: 1000 }, newPaymentReference));
    expect(refs.size).toBe(1000);
    for (const ref of refs) expect(ref).toMatch(/^KP-[0-9A-F]{24}$/);
  });
});
