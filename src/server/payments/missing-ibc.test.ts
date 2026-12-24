import { beforeEach, describe, expect, it, vi } from "vitest";

import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { ADMIN, P1, R1, residentSession, seedPaymentsFixture } from "@/test/payments-fixture";
import { EVENTS_SECRET, signedWompiEvent, wompiTransaction } from "@/test/wompi-webhook";

import type { Db } from "../auth/types";

import { createPaymentIntent } from "./intents";
import { BALANCE_UNAVAILABLE, getResidentBalance } from "./lot-fees";
import { handleWompiWebhook } from "./webhook";

/**
 * Falta el IBC de diciembre de 2026 (aún no publicado). Solo se bloquea lo que
 * necesita liquidar mora con ese mes: quien paga dentro del plazo, o no tiene
 * cuotas vencidas, paga con normalidad.
 */
const shared = sharedTestDb();
let sql: TestSql;
let db: Db;

/** Lote de Laura solo con la cuota de diciembre (sin cuotas vencidas). */
const L4 = "20000000-0000-4000-8000-000000000004";
const DIC4 = "40000000-0000-4000-8000-000000000040";
const lauraL4 = () => residentSession({ lotId: L4, lotLabel: "Manzana 4 · Lote 14" });

const rows = async <T = Record<string, unknown>>(statement: string) => (await sql.query<T>(statement)).rows;

/** Laura paga el total de su lote el día `day` (a las 10:00 de Bogotá) y Wompi lo aprueba. */
async function payTotal(session: ReturnType<typeof residentSession>, day: string, reference: string) {
  const at = new Date(`${day}T15:00:00Z`);
  const intent = await createPaymentIntent(db, session, { mode: "total" }, { today: day, now: at, newReference: () => reference });
  const tx = wompiTransaction({ id: `tx-${reference}`, reference, amountInCents: intent.amount * 100, createdAt: at, finalizedAt: at });
  const status = await handleWompiWebhook(
    db,
    signedWompiEvent({ ...tx, status: "APPROVED" }, { timestamp: Math.floor(at.getTime() / 1000) }),
    null,
    { eventsSecret: EVENTS_SECRET, environment: "sandbox", getTransaction: async () => tx },
  );
  expect(status).toBe(200);
  return intent;
}

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  await sql.exec(`
    delete from ibc_rates where month = '2026-12-01';
    insert into lots (id, project_id, block_number, lot_number, area_m2, location) values ('${L4}', '${P1}', '4', '14', 100, 'middle');
    insert into lot_residents (project_id, lot_id, resident_id, relation) values ('${P1}', '${L4}', '${R1}', 'owner');
    insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by, created_at) values
      ('${DIC4}', '${P1}', '${L4}', '2026-12-01', 'ordinary', 348000, 'Acta 12', '${ADMIN}', '2026-12-01 12:00:00');
  `);
  vi.restoreAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("mes sin IBC: solo se bloquea lo que necesita su mora", () => {
  it("sin cuotas vencidas, paga dentro del plazo con normalidad: sin mora y sin usar el IBC que falta", async () => {
    expect(await getResidentBalance(db, lauraL4(), "2026-12-03")).toMatchObject({ capital: 348_000, interest: 0, total: 348_000 });
    const intent = await payTotal(lauraL4(), "2026-12-03", "KP-L4");
    expect(intent.amount).toBe(348_000);

    expect(await rows(`select fee_id, interest, capital from payment_allocations where lot_id = '${L4}'`)).toEqual([
      { fee_id: DIC4, interest: 0, capital: 348_000 },
    ]);
    expect(await rows(`select kind from payment_alerts where lot_id = '${L4}'`)).toEqual([]);
    // No usó ningún IBC (no hubo mora): diciembre sigue libre para registrarse.
    expect(await rows(`select cast(kind as char) as kind from rate_usages where kind = 'ibc'`)).toEqual([]);
  });

  it("el día 5 (último sin intereses) también paga; pasado el plazo, ese lote sí queda bloqueado", async () => {
    expect(await getResidentBalance(db, lauraL4(), "2026-12-05")).toMatchObject({ interest: 0, total: 348_000 });
    await expect(getResidentBalance(db, lauraL4(), "2026-12-06")).rejects.toThrow(BALANCE_UNAVAILABLE);
  });

  it("el mismo día, el lote con cuotas vencidas (su mora corre en diciembre) sí se bloquea, y no afecta al otro", async () => {
    // Lote 1: octubre y noviembre vencidas; su mora de diciembre necesita el IBC que falta.
    await expect(getResidentBalance(db, residentSession(), "2026-12-03")).rejects.toThrow(BALANCE_UNAVAILABLE);
    await payTotal(lauraL4(), "2026-12-03", "KP-L4");
    expect(await rows(`select count(*) as n from payments where lot_id = '${L4}'`)).toEqual([{ n: 1 }]);
  });
});
