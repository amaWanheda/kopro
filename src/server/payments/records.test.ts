import { beforeEach, describe, expect, it, vi } from "vitest";
import readXlsxFile from "read-excel-file/node";

import { manualAdjustmentSchema } from "@/lib/validation/adjustments";
import {
  creditApplicationPreviewSchema,
  creditApplicationSchema,
  creditCancellationSchema,
  creditRefundSchema,
} from "@/lib/validation/lot-credits";
import { paymentFiltersSchema } from "@/lib/validation/payment-filters";
import { ADMIN, L1, L2, L3, NOW, P1, P2, handOverL1ToPedro, pedroSession, residentSession, seedPaymentsFixture, TODAY, TOTAL } from "@/test/payments-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { EVENTS_SECRET, signedWompiEvent, wompiTransaction } from "@/test/wompi-webhook";

import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { recordManualAdjustment } from "../adjustments";
import { applyLotCredit, cancelCreditMovement, previewCreditApplication, recordCreditRefund } from "../lot-credits";
import { updateLot } from "../lots";
import { ForbiddenError } from "../session";

import { buildPaymentsWorkbook } from "./export-xlsx";
import { createPaymentIntent } from "./intents";
import {
  exportPaymentRecords,
  getPaymentDetail,
  getResidentReceipt,
  getStaffReceipt,
  listLotPaymentHistory,
  listPaymentRecords,
  paymentTotals,
} from "./records";
import { handleWompiWebhook } from "./webhook";
import type { WompiTransaction } from "./wompi/client";

const shared = sharedTestDb();

let sql: TestSql;
let db: Db;
let wompi: Map<string, WompiTransaction>;

const staff = (role: ProjectSession["role"] = "admin", over: Partial<ProjectSession> = {}): ProjectSession => ({
  authUserId: ADMIN,
  userName: "Ana",
  role,
  projectId: P1,
  projectName: "Proyecto A",
  ...over,
});
const filters = (input: Record<string, string> = {}) => paymentFiltersSchema.parse(input);
const rows = async <T = Record<string, unknown>>(statement: string) => (await sql.query<T>(statement)).rows;

async function wompiSays(tx: WompiTransaction) {
  wompi.set(tx.id, tx);
  const at = tx.finalizedAt ?? NOW;
  const status = await handleWompiWebhook(
    db,
    signedWompiEvent({ ...tx, status: tx.status.toUpperCase() }, { timestamp: Math.floor(at.getTime() / 1000) }),
    null,
    { eventsSecret: EVENTS_SECRET, environment: "sandbox", getTransaction: async (id) => wompi.get(id) ?? null },
  );
  expect(status).toBe(200);
}

/** 11:30 p. m. del 17/12/2026 en Bogotá (ya 18 en UTC). */
const LATE_17 = new Date("2026-12-18T04:30:00.000Z");

/**
 * - KP-1: Laura abona $1.000.000 el 17/12 (Bogotá) y Wompi luego lo anula: Anulado.
 * Después de KP-1 y KP-3 el lote pasa de Laura a Pedro.
 * - KP-2: Pedro paga el total el 18/12: Aplicado, con saldo a favor.
 * - KP-3: Laura intenta pagar el total y Wompi lo rechaza: Rechazado.
 * - KP-4: Pedro abona $60.000, pero falta el IBC de una cuota de septiembre: Pendiente de aplicar.
 */
async function seedRecords() {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const deps = (reference: string) => ({ today: TODAY, now: NOW, newReference: () => reference });
  await createPaymentIntent(db, residentSession(), { mode: "partial", amount: 1_000_000 }, deps("KP-1"));
  await createPaymentIntent(db, residentSession(), { mode: "total" }, deps("KP-3"));
  // El lote pasa a Pedro (un solo residente por lote); los intentos de Laura siguen vivos.
  await handOverL1ToPedro(sql);
  await createPaymentIntent(db, pedroSession(), { mode: "total" }, deps("KP-2"));
  await createPaymentIntent(db, pedroSession(), { mode: "partial", amount: 60_000 }, deps("KP-4"));

  const kp1 = wompiTransaction({ id: "tx-1", reference: "KP-1", amountInCents: 100_000_000, finalizedAt: LATE_17 });
  await wompiSays(kp1);
  await wompiSays(wompiTransaction({ id: "tx-2", reference: "KP-2", amountInCents: TOTAL * 100 }));
  await wompiSays(wompiTransaction({ id: "tx-3", reference: "KP-3", amountInCents: TOTAL * 100, status: "declined" }));
  await sql.exec(`insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by)
    values (uuid(), '${P1}', '${L1}', '2026-09-01', 'ordinary', 348000, 'Acta 12', '${ADMIN}')`);
  await wompiSays(wompiTransaction({ id: "tx-4", reference: "KP-4", amountInCents: 6_000_000 }));
  await wompiSays({ ...kp1, status: "voided" });
}

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  wompi = new Map();
  vi.restoreAllMocks();
});

describe("consulta de pagos del panel", () => {
  it("deriva el estado de cada transacción y muestra la imputación resumida", async () => {
    await seedRecords();
    const { rows: list, total, page } = await listPaymentRecords(db, staff("consejo"), filters());
    expect(total).toBe(4);
    expect(page).toBe(1);
    const byRef = Object.fromEntries(list.map((r) => [r.reference, r]));
    const [credit] = await rows<{ amount: number }>(`select lc.amount from lot_credits lc join payments p on p.id = lc.payment_id where p.provider_transaction_id = 'tx-2'`);

    expect(byRef["KP-1"]).toMatchObject({
      status: "reversed",
      amount: 1_000_000,
      credit: 0,
      receiptNumber: 1,
      blockNumber: "4",
      lotNumber: "12",
      residentName: "Laura Gómez",
      transactionId: "tx-1",
      reversalReason: "Anulación en Wompi de la transacción tx-1",
    });
    expect(byRef["KP-1"]?.capital + (byRef["KP-1"]?.interest ?? 0)).toBe(1_000_000);
    // La fecha del pago no depende de la zona horaria del servidor (DATETIME en UTC).
    expect(byRef["KP-1"]?.date).toEqual(LATE_17);
    expect(byRef["KP-1"]?.reversalId).toEqual(expect.any(String));
    expect(byRef["KP-2"]).toMatchObject({ status: "applied", amount: TOTAL, credit: credit?.amount, receiptNumber: 2, residentName: "Pedro Ruiz" });
    expect((credit?.amount ?? 0) > 0).toBe(true);
    expect(byRef["KP-3"]).toMatchObject({ status: "declined", paymentId: null, receiptNumber: null, capital: 0 });
    expect(byRef["KP-4"]).toMatchObject({ status: "unapplied", paymentId: null, amount: 60_000 });
  });

  it("totales del filtro: recaudado = capital + intereses + saldos a favor; las anulaciones aparte", async () => {
    await seedRecords();
    const [credit] = await rows<{ amount: number }>(`select lc.amount from lot_credits lc join payments p on p.id = lc.payment_id where p.provider_transaction_id = 'tx-2'`);
    const totals = await paymentTotals(db, staff(), filters());
    expect(totals).toMatchObject({ count: 4, collected: TOTAL, credit: credit?.amount, reversedCount: 1, reversedAmount: 1_000_000 });
    expect(totals.capital + totals.interest + totals.credit).toBe(totals.collected);
  });

  it("filtra por fechas de Bogotá, estado, manzana y búsqueda por lote o referencia", async () => {
    await seedRecords();
    const refs = async (input: Record<string, string>) =>
      (await listPaymentRecords(db, staff(), filters(input))).rows.map((r) => r.reference).sort();

    // 11:30 p. m. del 17 en Bogotá es el 17, aunque en UTC ya sea el 18.
    expect(await refs({ from: "2026-12-17", to: "2026-12-17" })).toEqual(["KP-1"]);
    expect(await refs({ status: "applied" })).toEqual(["KP-2"]);
    expect(await refs({ status: "unapplied" })).toEqual(["KP-4"]);
    expect(await refs({ status: "reversed" })).toEqual(["KP-1"]);
    expect(await refs({ block: "4" })).toHaveLength(4);
    expect(await refs({ block: "9" })).toEqual([]);
    expect(await refs({ q: "kp-2" })).toEqual(["KP-2"]);
    expect(await refs({ q: "12" })).toHaveLength(4);
    expect(await refs({ q: "4-12" })).toHaveLength(4);
    expect(await refs({ q: "4-13" })).toEqual([]);
    expect(await refs({ q: "%" })).toEqual([]);
    // Valores inválidos se ignoran.
    expect(filters({ from: "2026-02-30", status: "otro", page: "-1" })).toMatchObject({ from: undefined, status: undefined, page: 1 });
  });

  it("solo ve el proyecto de la sesión", async () => {
    await seedRecords();
    expect((await listPaymentRecords(db, staff("admin", { projectId: "10000000-0000-4000-8000-000000000002" }), filters())).total).toBe(0);
  });
});

describe("detalle de un pago", () => {
  it("anulado: imputación por cuota, comprobante, ajuste de reversión y bitácora", async () => {
    await seedRecords();
    const [intent] = await rows<{ id: string }>(`select id from payment_intents where reference = 'KP-1'`);
    const detail = await getPaymentDetail(db, staff("consejo"), intent?.id ?? "");
    expect(detail?.record).toMatchObject({ status: "reversed", receiptNumber: 1, transactionId: "tx-1" });
    expect(detail?.allocations.map((a) => a.period)).toEqual(["2026-10-01", "2026-11-01", "2026-12-01"]);
    expect(detail?.allocations.reduce((s, a) => s + a.interest + a.capital, 0)).toBe(1_000_000);
    expect(detail?.adjustments).toEqual([
      expect.objectContaining({ id: detail?.record.reversalId, kind: "payment_reversal", amount: 1_000_000, reversedCredit: 0 }),
    ]);
    const actions = detail?.audit.map((a) => a.action) ?? [];
    expect(actions).toEqual(expect.arrayContaining(["payment_intent.created", "payment.approved", "payment.reversed"]));
  });

  it("no muestra pagos de otro proyecto ni ids inválidos", async () => {
    await seedRecords();
    const [intent] = await rows<{ id: string }>(`select id from payment_intents where reference = 'KP-2'`);
    expect(await getPaymentDetail(db, staff("admin", { projectId: "10000000-0000-4000-8000-000000000002" }), intent?.id ?? "")).toBeNull();
    expect(await getPaymentDetail(db, staff(), "no-es-un-id")).toBeNull();
  });
});

describe("exportación contable", () => {
  it("solo superadmin, admin y contador; queda en la bitácora", async () => {
    await seedRecords();
    await expect(exportPaymentRecords(db, staff("consejo"), filters())).rejects.toThrow(ForbiddenError);
    await exportPaymentRecords(db, staff("contador"), filters({ status: "applied" }));
    expect(await rows(`select action, actor_user_id, after from audit_log where action = 'payments.exported'`)).toEqual([
      {
        action: "payments.exported",
        actor_user_id: ADMIN,
        after: { filters: { q: "", status: "applied" }, payments: 1, adjustments: 1, creditMovements: 0 },
      },
    ]);
  });

  it("archivo .xlsx: muestra el tipo de cada cargo, también las multas, después de la ordinaria del periodo", async () => {
    await sql.exec(`insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, reason, created_by)
      values (uuid(), '${P1}', '${L1}', '2026-12-01', 'fine', 80000, 'Decisión del consejo 3', 'Ruido', '${ADMIN}')`);
    const deps = { today: TODAY, now: NOW, newReference: () => "KP-9" };
    await createPaymentIntent(db, residentSession(), { mode: "total" }, deps);
    await wompiSays(wompiTransaction({ id: "tx-9", reference: "KP-9", amountInCents: (TOTAL + 80_000) * 100 }));

    const [sheet] = await readXlsxFile(await buildPaymentsWorkbook(await exportPaymentRecords(db, staff(), filters())));
    const concepts = (sheet?.data ?? []).filter((l) => l[4] === "KP-9").map((l) => [l[8], l[9], l[10]]);
    expect(concepts).toEqual([
      ["Cuota ordinaria 2026-10", 16_600, 348_000],
      ["Cuota ordinaria 2026-11", 10_002, 348_000],
      ["Cuota ordinaria 2026-12", 3_618, 348_000],
      ["Multa 2026-12", 0, 80_000],
    ]);
  });

  it("archivo .xlsx: hoja de pagos con imputación por cuota y hoja de ajustes y anulaciones, en pesos enteros", async () => {
    await seedRecords();
    const data = await exportPaymentRecords(db, staff(), filters());
    const file = await buildPaymentsWorkbook(data);

    const sheets = await readXlsxFile(file);
    expect(sheets.map((s) => s.sheet)).toEqual(["Pagos", "Ajustes y anulaciones", "Movimientos de saldo a favor"]);
    const [header, ...lines] = sheets[0]?.data ?? [];
    expect(header).toEqual([
      "Fecha",
      "Manzana",
      "Lote",
      "Residente",
      "Referencia",
      "Transacción Wompi",
      "Comprobante",
      "Estado",
      "Concepto",
      "Intereses",
      "Capital",
      "Saldo a favor",
      "Total",
      "Ajuste de reversión",
      "Manzana y lote del comprobante",
    ]);
    // KP-1 (3 cuotas), KP-2 (cuotas que cubrió + saldo a favor), KP-3 y KP-4 (una línea sin imputación).
    const kp1 = lines.filter((l) => l[4] === "KP-1");
    expect(kp1).toHaveLength(3);
    // Hora de Bogotá (11:30 p. m. del 17/12), sea cual sea la zona horaria del servidor.
    expect(kp1.every((l) => l[0] instanceof Date && l[0].toISOString() === "2026-12-17T23:30:00.000Z")).toBe(true);
    expect(kp1.every((l) => l[7] === "Anulado")).toBe(true);
    expect(kp1.reduce((s, l) => s + Number(l[12]), 0)).toBe(1_000_000);
    const kp2 = lines.filter((l) => l[4] === "KP-2");
    expect(kp2.at(-1)?.slice(8, 13)).toEqual(["Saldo a favor", 0, 0, data.lines.find((l) => l.record.reference === "KP-2")?.record.credit, data.lines.find((l) => l.record.reference === "KP-2")?.record.credit]);
    expect(kp2.reduce((s, l) => s + Number(l[12]), 0)).toBe(TOTAL);
    expect(lines.filter((l) => l[4] === "KP-3")).toEqual([[expect.anything(), "4", "12", "Laura Gómez", "KP-3", "tx-3", null, "Rechazado", "Sin imputación", 0, 0, 0, 0, null, null]]);
    expect(kp1.every((l) => l[14] === "4-12")).toBe(true);
    // Montos como números enteros, nunca texto con decimales.
    expect(lines.flatMap((l) => l.slice(9, 13)).every((v) => Number.isInteger(v))).toBe(true);
    // Sin cédulas.
    expect(JSON.stringify(sheets)).not.toContain("4050");

    const [adjHeader, ...adjustments] = sheets[1]?.data ?? [];
    expect(adjHeader).toEqual([
      "Fecha",
      "Manzana",
      "Lote",
      "Tipo",
      "Referencia del pago",
      "Comprobante anulado",
      "Motivo",
      "Intereses revertidos",
      "Capital revertido",
      "Saldo a favor revertido",
      "Monto",
      "Id del ajuste",
      "Manzana y lote del comprobante",
    ]);
    expect(adjustments).toHaveLength(1);
    expect(adjustments[0]?.slice(1, 7)).toEqual(["4", "12", "Anulación de pago", "KP-1", 1, "Anulación en Wompi de la transacción tx-1"]);
    expect(adjustments[0]?.[10]).toBe(1_000_000);
    expect(adjustments[0]?.[12]).toBe("4-12");
  });
});

describe("historial del portal", () => {
  it("el residente ve los pagos de su lote; el anulado, como Anulado con el motivo", async () => {
    await seedRecords();
    const history = await listLotPaymentHistory(db, residentSession());
    expect(history.map((h) => [h.reference, h.status]).sort()).toEqual([
      ["KP-1", "reversed"],
      ["KP-2", "applied"],
      ["KP-4", "unapplied"],
    ]);
    expect(history.find((h) => h.reference === "KP-1")?.reversalReason).toBe("Anulación en Wompi de la transacción tx-1");
    expect(await listLotPaymentHistory(db, residentSession({ lotId: "20000000-0000-4000-8000-000000000002" }))).toEqual([]);
  });
});

describe("comprobante", () => {
  const intentOf = async (reference: string) =>
    (await rows<{ id: string }>(`select id from payment_intents where reference = '${reference}'`))[0]?.id ?? "";

  it("pago aplicado: número, fecha, lote, valor, medio, referencia, imputación y saldo a favor; sin cédula ni nombre", async () => {
    await seedRecords();
    const id = await intentOf("KP-2");
    const receipt = await getResidentReceipt(db, residentSession(), id);
    expect(receipt).toMatchObject({
      id,
      number: 2,
      projectName: "Proyecto A",
      projectNit: "900123456",
      blockNumber: "4",
      lotNumber: "12",
      amount: TOTAL,
      transactionId: "tx-2",
      reference: "KP-2",
      status: "applied",
      reversalReason: null,
    });
    const allocated = (receipt?.allocations ?? []).reduce((t, a) => t + a.interest + a.capital, 0);
    expect(allocated + (receipt?.credit ?? 0)).toBe(TOTAL);
    expect(receipt?.credit).toBeGreaterThan(0);
    // Lo mismo para la administración, con cualquier rol de lectura.
    for (const role of ["admin", "consejo", "contador", "superadmin"] as const) {
      expect(await getStaffReceipt(db, staff(role), id)).toEqual(receipt);
    }
    expect(JSON.stringify(receipt)).not.toMatch(/4050|Laura|Pedro/);
  });

  it("pago anulado: el comprobante sigue disponible y dice que se anuló", async () => {
    await seedRecords();
    expect(await getResidentReceipt(db, residentSession(), await intentOf("KP-1"))).toMatchObject({
      number: 1,
      status: "reversed",
      reversalReason: expect.stringContaining("Anulación en Wompi"),
    });
  });

  it("sin comprobante para pagos rechazados o pendientes de aplicar", async () => {
    await seedRecords();
    for (const reference of ["KP-3", "KP-4"]) {
      const id = await intentOf(reference);
      expect(await getResidentReceipt(db, residentSession(), id)).toBeNull();
      expect(await getStaffReceipt(db, staff(), id)).toBeNull();
    }
  });

  it("acceso denegado a pagos de otro lote o de otro proyecto", async () => {
    await seedRecords();
    const id = await intentOf("KP-2");
    // Otro lote del mismo proyecto.
    expect(await getResidentReceipt(db, residentSession({ lotId: L2 }), id)).toBeNull();
    // Otro proyecto (residente y administración).
    expect(await getResidentReceipt(db, residentSession({ projectId: P2, lotId: L3 }), id)).toBeNull();
    expect(await getStaffReceipt(db, staff("admin", { projectId: P2 }), id)).toBeNull();
    // Ids inválidos o inexistentes.
    expect(await getStaffReceipt(db, staff(), "no-es-un-id")).toBeNull();
    expect(await getStaffReceipt(db, staff(), "00000000-0000-4000-8000-000000000000")).toBeNull();
  });

  it("guarda la manzana y el lote de su emisión: renumerar el lote no cambia los comprobantes anteriores", async () => {
    const pay = async (reference: string, mode: { mode: "partial"; amount: number } | { mode: "total" }, tx: string) => {
      await createPaymentIntent(db, residentSession(), mode, { today: TODAY, now: NOW, newReference: () => reference });
      const [intent] = await rows<{ amount: number }>(`select amount from payment_intents where reference = '${reference}'`);
      await wompiSays(wompiTransaction({ id: tx, reference, amountInCents: Number(intent?.amount) * 100 }));
      return intentOf(reference);
    };
    const before = await pay("KP-A", { mode: "partial", amount: 400_000 }, "tx-a");
    // L1 (4-12) pasa a ser la manzana 7, lote 3.
    await updateLot(
      db,
      staff(),
      L1,
      { blockNumber: "7", lotNumber: "3", areaM2: "120.50", location: "corner", status: "available" },
      { now: NOW, accepted: ["identity"] },
    );
    const after = await pay("KP-B", { mode: "total" }, "tx-b");

    for (const [id, block, lot] of [
      [before, "4", "12"],
      [after, "7", "3"],
    ] as const) {
      expect(await getStaffReceipt(db, staff(), id)).toMatchObject({ blockNumber: block, lotNumber: lot });
      expect(await getResidentReceipt(db, residentSession(), id)).toMatchObject({ blockNumber: block, lotNumber: lot });
    }
    // La lista y el detalle siguen con los actuales del lote.
    const { rows: list } = await listPaymentRecords(db, staff(), filters());
    expect(list.map((r) => [r.reference, r.blockNumber, r.lotNumber]).sort()).toEqual([
      ["KP-A", "7", "3"],
      ["KP-B", "7", "3"],
    ]);
    expect((await getPaymentDetail(db, staff(), before))?.record).toMatchObject({ blockNumber: "7", lotNumber: "3" });

    // Excel: Manzana y Lote actuales; al final, los del comprobante.
    const [sheet] = await readXlsxFile(await buildPaymentsWorkbook(await exportPaymentRecords(db, staff(), filters())));
    const lines = (sheet?.data ?? []).slice(1);
    const byRef = (reference: string) => lines.filter((l) => l[4] === reference).map((l) => [l[1], l[2], l[14]]);
    expect(byRef("KP-A").length).toBeGreaterThan(0);
    expect(new Set(byRef("KP-A").map(String))).toEqual(new Set(["7,3,4-12"]));
    expect(new Set(byRef("KP-B").map(String))).toEqual(new Set(["7,3,7-3"]));
  });

});

describe("exportación contable: movimientos de saldo a favor", () => {
  /** 10 a. m. del 22/12/2026 en Bogotá. */
  const D22 = new Date("2026-12-22T15:00:00.000Z");
  const CREDIT = 348_000 + 16_600;

  /**
   * Laura abona 400.000 el 18/12; la administración baja octubre a $0 (364.600 a favor) y el 22/12
   * aplica 100.000, registra una devolución de 50.000 y la anula.
   */
  async function seedMovements() {
    await createPaymentIntent(db, residentSession(), { mode: "partial", amount: 400_000 }, { today: TODAY, now: NOW, newReference: () => "KP-1" });
    await wompiSays(wompiTransaction({ id: "tx-1", reference: "KP-1", amountInCents: 40_000_000 }));
    const oct = "40000000-0000-4000-8000-000000000010";
    await recordManualAdjustment(db, staff(), manualAdjustmentSchema.parse({ feeId: oct, lotId: L1, amount: "-348.000", reason: "Exonerada" }), NOW);
    const [credit] = await rows<{ id: string }>(`select id from lot_credits`);
    const creditId = credit?.id ?? "";
    const plan = await previewCreditApplication(db, staff(), creditApplicationPreviewSchema.parse({ lotId: L1, creditId, amount: "100.000" }), D22);
    const applied = await applyLotCredit(
      db,
      staff(),
      creditApplicationSchema.parse({
        lotId: L1,
        creditId,
        amount: "100.000",
        expected: plan.lines.map((l) => ({ feeId: l.feeId, interest: l.interest, capital: l.capital })),
      }),
      D22,
    );
    const refund = await recordCreditRefund(
      db,
      staff(),
      creditRefundSchema.parse({ lotId: L1, creditId, amount: "50.000", refundedOn: "2026-12-22", method: "bank_transfer", reference: "TRF-9", expectedAvailable: CREDIT - 100_000 }),
      new Date(D22.getTime() + 60_000),
    );
    const cancellation = await cancelCreditMovement(db, staff(), creditCancellationSchema.parse({ lotId: L1, movementId: refund.movementId, reason: "Rebotó" }), new Date(D22.getTime() + 120_000));
    return { plan, applied, refund, cancellation };
  }

  it("una línea por cuota en cada aplicación, la devolución con su medio y la anulación con lo que anula", async () => {
    const { plan, applied, refund, cancellation } = await seedMovements();
    const data = await exportPaymentRecords(db, staff(), filters());
    expect(data.creditMovements.map((m) => [m.kind, m.amount])).toEqual([
      ["application", 100_000],
      ["refund", 50_000],
      ["cancellation", 50_000],
    ]);

    const sheets = await readXlsxFile(await buildPaymentsWorkbook(data));
    const movements = sheets.find((sh) => sh.sheet === "Movimientos de saldo a favor")?.data ?? [];
    const [header, ...lines] = movements;
    expect(header).toEqual([
      "Fecha",
      "Manzana",
      "Lote",
      "Tipo",
      "Importe",
      "Cuota",
      "Intereses",
      "Capital",
      "Medio de la devolución",
      "Fecha de la devolución",
      "Referencia de la devolución",
      "Movimiento anulado",
      "Id del movimiento",
    ]);
    const applicationLines = lines.filter((l) => l[3] === "Aplicación");
    expect(applicationLines.map((l) => [l[1], l[2], l[4], l[5], l[6], l[7], l[12]])).toEqual(
      plan.lines.map((p) => ["4", "12", 100_000, `Cuota ordinaria ${p.period.slice(0, 7)}`, p.interest, p.capital, applied.movementId]),
    );
    expect(applicationLines.reduce((t, l) => t + Number(l[6]) + Number(l[7]), 0)).toBe(100_000);
    expect(lines.find((l) => l[3] === "Devolución")?.slice(4, 13)).toEqual([
      50_000,
      null,
      null,
      null,
      "Transferencia bancaria",
      "2026-12-22",
      "TRF-9",
      null,
      refund.movementId,
    ]);
    expect(lines.find((l) => l[3] === "Anulación")?.slice(11, 13)).toEqual([`Devolución ${refund.movementId}`, cancellation.movementId]);
  });

  it("no cambia las hojas de pagos: una aplicación no es un pago recibido", async () => {
    await seedMovements();
    const data = await exportPaymentRecords(db, staff(), filters());
    expect(data.lines.map((l) => l.record.reference)).toEqual(["KP-1"]);
    const sheets = await readXlsxFile(await buildPaymentsWorkbook(data));
    const pagos = sheets[0]?.data.slice(1) ?? [];
    expect(pagos.every((l) => l[4] === "KP-1")).toBe(true);
    expect(pagos.reduce((t, l) => t + Number(l[12]), 0)).toBe(400_000);
    expect(sheets[1]?.data.slice(1).map((l) => l[3])).toEqual(["Ajuste manual"]);
    expect((await paymentTotals(db, staff(), filters())).collected).toBe(400_000);
  });

  it("mismo filtro de fechas por la fecha del movimiento, y solo el proyecto de la sesión", async () => {
    await seedMovements();
    expect((await exportPaymentRecords(db, staff(), filters({ from: "2026-12-23" }))).creditMovements).toEqual([]);
    expect((await exportPaymentRecords(db, staff(), filters({ to: "2026-12-21" }))).creditMovements).toEqual([]);
    expect((await exportPaymentRecords(db, staff(), filters({ from: "2026-12-22", to: "2026-12-22" }))).creditMovements).toHaveLength(3);
    expect((await exportPaymentRecords(db, staff(), filters({ q: "4-13" }))).creditMovements).toEqual([]);
    // Otro proyecto no ve los movimientos de P1.
    expect((await exportPaymentRecords(db, staff("admin", { projectId: P2 }), filters())).creditMovements).toEqual([]);
  });
});
