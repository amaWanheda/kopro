import type { PGlite } from "@electric-sql/pglite";
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  L2,
  NOW,
  P2,
  handOverL1ToPedro,
  pedroSession,
  residentSession,
  seedPaymentsFixture,
  TODAY,
  TOTAL,
} from "@/test/payments-fixture";
import { createTestDb } from "@/test/pglite";

import type { ResidentSession } from "../auth/resident-session";
import type { Db } from "../auth/types";

import { CHECKOUT_ERROR, type CheckoutConfig, startCheckout } from "./start-checkout";

const SECRET = "test_integrity_unit";
const REDIRECT = "https://portal.example.co/portal/pagos/resultado";
const CONFIG: CheckoutConfig = {
  wompi: { publicKey: "pub_test_unit", integritySecret: SECRET },
  redirectUrl: REDIRECT,
};

let pg: PGlite;
let db: Db;

const deps = (over: { reference?: string; config?: () => CheckoutConfig } = {}) => ({
  config: over.config ?? vi.fn(() => CONFIG),
  today: TODAY,
  now: NOW,
  newReference: () => over.reference ?? "KP-UNIT1",
});

const fields = (result: Awaited<ReturnType<typeof startCheckout>>) => {
  if (!result.ok) throw new Error(result.error);
  return Object.fromEntries(result.data.fields.map((f) => [f.name, f.value]));
};

const intentCount = async () =>
  (await pg.query<{ n: number }>(`select count(*)::int as n from payment_intents`)).rows[0]?.n;

beforeEach(async () => {
  const test = await createTestDb();
  pg = test.pg;
  db = test.db;
  await seedPaymentsFixture(pg);
});

describe("startCheckout (server action de pago)", () => {
  it("devuelve el Web Checkout firmado con el total recalculado en el servidor", async () => {
    const result = await startCheckout(db, residentSession(), { mode: "total" }, deps());
    const cents = String(TOTAL * 100);
    const expires = "2026-12-18T15:30:00.000Z";
    expect(result.ok && result.data.action).toBe("https://checkout.wompi.co/p/");
    expect(fields(result)).toEqual({
      "public-key": "pub_test_unit",
      currency: "COP",
      "amount-in-cents": cents,
      reference: "KP-UNIT1",
      "signature:integrity": createHash("sha256").update(`KP-UNIT1${cents}COP${expires}${SECRET}`).digest("hex"),
      "redirect-url": REDIRECT,
      "expiration-time": expires,
    });
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it("un abono válido usa el monto elegido; el mismo abono repetido reutiliza el intento", async () => {
    const first = fields(await startCheckout(db, residentSession(), { mode: "partial", amount: 400_000 }, deps()));
    expect(first["amount-in-cents"]).toBe("40000000");
    const again = fields(
      await startCheckout(db, residentSession(), { mode: "partial", amount: 400_000 }, deps({ reference: "KP-UNIT2" })),
    );
    expect(again).toEqual(first);
    expect(await intentCount()).toBe(1);
  });

  it.each([
    [{ mode: "partial", amount: 49_999 }, "El abono mínimo es de $50.000."],
    [{ mode: "partial", amount: TOTAL + 1 }, `El abono no puede superar tu saldo de $${TOTAL.toLocaleString("es-CO")}.`],
    [{ mode: "partial", amount: 0 }, null],
    [{ mode: "partial", amount: -1 }, null],
    [{ mode: "partial", amount: 50_000.5 }, null],
    [{ mode: "partial", amount: "60000" }, null],
    [{ mode: "partial" }, null],
    [{ amount: 60_000 }, null],
    ["total", null],
    [null, null],
  ])("rechaza el monto %j sin crear intentos", async (input, message) => {
    const result = await startCheckout(db, residentSession(), input, deps());
    expect(result.ok).toBe(false);
    if (!result.ok && message) expect(result.error).toBe(message);
    expect(await intentCount()).toBe(0);
  });

  it("ignora montos, proyecto, lote o residente que lleguen del cliente en el pago total", async () => {
    const input = { mode: "total", amount: 1, projectId: P2, lotId: L2, residentId: "x" };
    expect(fields(await startCheckout(db, residentSession(), input, deps()))["amount-in-cents"]).toBe(String(TOTAL * 100));
    const row = (await pg.query(`select project_id, lot_id, resident_id from payment_intents`)).rows[0];
    expect(row).toEqual({ project_id: residentSession().projectId, lot_id: residentSession().lotId, resident_id: residentSession().residentId });
  });

  it("no entrega el intento de otro residente del mismo lote: Pedro recibe su propia referencia", async () => {
    const laura = fields(await startCheckout(db, residentSession(), { mode: "total" }, deps()));
    await handOverL1ToPedro(pg);
    const pedro = fields(await startCheckout(db, pedroSession(), { mode: "total" }, deps({ reference: "KP-PEDRO" })));
    expect(laura.reference).toBe("KP-UNIT1");
    expect(pedro.reference).toBe("KP-PEDRO");
  });

  it("un residente que no está asociado al lote de la sesión no crea intentos", async () => {
    const result = await startCheckout(db, residentSession({ lotId: L2 }), { mode: "total" }, deps());
    expect(result).toEqual({ ok: false, error: expect.any(String) });
    expect(await intentCount()).toBe(0);
  });


  it("solo la usa un residente", async () => {
    const staff = { ...residentSession(), role: "admin" } as unknown as ResidentSession;
    const result = await startCheckout(db, staff, { mode: "total" }, deps());
    expect(result.ok).toBe(false);
    expect(await intentCount()).toBe(0);
  });

  it("sin llaves de Wompi responde un error genérico y no deja un intento huérfano", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const config = () => {
      throw new Error("Falta WOMPI_INTEGRITY_SECRET");
    };
    const result = await startCheckout(db, residentSession(), { mode: "total" }, deps({ config }));
    expect(result).toEqual({ ok: false, error: CHECKOUT_ERROR });
    expect(log).toHaveBeenCalledOnce();
    expect(await intentCount()).toBe(0);
  });
});
