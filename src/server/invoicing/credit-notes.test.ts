import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { creditRefundSchema } from "@/lib/validation/lot-credits";
import {
  insertRange,
  insertVatRate,
  invoiceLatePayment,
  invoiceRequestIdOf,
  paymentIdOf,
  storeResidentDocument,
  TEST_DIAN_ENV,
  TEST_ISSUER,
  TEST_PII_KEYRING,
  testSigningCertificate,
} from "@/test/invoicing-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { ADMIN, L1, NOW, P1, residentSession, seedPaymentsFixture, TODAY, TOTAL } from "@/test/payments-fixture";
import { EVENTS_SECRET, signedWompiEvent, wompiTransaction } from "@/test/wompi-webhook";

import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { UserError } from "../errors";
import { invoicingJobDeps } from "../jobs/invoicing";
import { listLotCredits, recordCreditRefund } from "../lot-credits";
import { createPaymentIntent } from "../payments/intents";
import { computeLotBalance } from "../payments/lot-fees";
import { handleWompiWebhook, reversePayment } from "../payments/webhook";

import { issueManualCreditNote, processCreditNoteRequest } from "./credit-notes";
import { type DianConfig, loadDianConfig } from "./dian-env";
import { processInvoiceRequest } from "./requests";
import { signCreditNote, signInvoice } from "./signing";
import { hasXmllint, validateCreditNoteXsd } from "./ubl/xsd-validate";

/**
 * Notas crédito (Fase 3): solicitudes, creación de la nota, rebajas del panel,
 * alerta de 24 horas y XML. Nada sale a la DIAN: la aceptación de las facturas
 * se simula en la base (o se firma con un certificado de PRUEBA).
 */

const shared = sharedTestDb();
let sql: TestSql;
let db: Db;
const rows = async <T = Record<string, unknown>>(statement: string, params: unknown[] = []) =>
  (await sql.query<T>(statement, params)).rows;

const staff = (role: ProjectSession["role"] = "admin"): ProjectSession => ({
  authUserId: ADMIN,
  userName: "Ana",
  role,
  projectId: P1,
  projectName: "Proyecto A",
});
const scope = { projectId: P1, lotId: L1 };
const LATER = new Date("2026-12-19T15:00:00.000Z");
const processOptions = { issuer: TEST_ISSUER, now: LATER };
const HOUR = 60 * 60 * 1000;

let config: DianConfig;

beforeAll(() => {
  const cert = testSigningCertificate();
  config = loadDianConfig({
    ...TEST_DIAN_ENV,
    DIAN_CERT_P12_BASE64: cert.p12Base64,
    DIAN_CERT_PASSWORD: cert.password,
    DIAN_TEST_SET_ID: "0d2e2883-eb8d-4f2c-a8b3-4b2a9a1d0e11",
  });
});

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  await insertVatRate(sql);
  await insertRange(sql, { prefix: "SETP", from: 990_000_000, to: 995_000_000, validFrom: "2019-01-19", validTo: "2030-01-19" });
  await storeResidentDocument(sql);
});

/* ------------------------------------------------------------------ */
/* Ayudas                                                              */
/* ------------------------------------------------------------------ */

/** La DIAN acepta la factura (simulado: CUFE, fecha de emisión y estado, como deja la consulta). */
async function accept(invoiceId: string): Promise<void> {
  await sql.query(
    "update invoices set cufe = repeat('a', 96), issue_date = '2026-12-18', issued_at = '2026-12-18 15:00:00.000', dian_status = 'accepted' where id = ?",
    [invoiceId],
  );
}

async function approve(reference: string, amount: number, paidAt = NOW): Promise<void> {
  const tx = wompiTransaction({ id: `tx-${reference}`, reference, amountInCents: amount * 100, createdAt: paidAt, finalizedAt: paidAt });
  const status = await handleWompiWebhook(
    db,
    signedWompiEvent({ ...tx, status: "APPROVED" }, { timestamp: Math.floor(paidAt.getTime() / 1000) }),
    null,
    { eventsSecret: EVENTS_SECRET, environment: "sandbox", getTransaction: async (id: string) => (id === tx.id ? tx : null) },
  );
  expect(status).toBe(200);
}

const voidPayment = (reference: string, amount: number) =>
  reversePayment(db, { ...wompiTransaction({ id: `tx-${reference}`, reference, amountInCents: amount * 100 }), status: "voided" });

async function invoiceOf(reference: string): Promise<string> {
  const requestId = await invoiceRequestIdOf(sql, await paymentIdOf(sql, reference));
  return (await processInvoiceRequest(db, requestId, { issuer: TEST_ISSUER, piiKeyring: TEST_PII_KEYRING, now: NOW })).invoiceId;
}

const requests = () =>
  rows<{ id: string; origin: string; status: string; attempts: number; invoice_id: string | null }>(
    "select id, origin, status, attempts, invoice_id from credit_note_requests order by created_at, id",
  );
const notes = () =>
  rows<{ id: string; invoice_id: string; origin: string; correction_code: string; prefix: string; number: number; subtotal: number; vat: number; total: number; dian_status: string }>(
    "select id, invoice_id, origin, correction_code, prefix, number, subtotal, vat, total, dian_status from credit_notes order by number",
  );
const noteLines = (creditNoteId: string) =>
  rows<{ invoice_line_id: string; concept: string; base: number; vat: number; total: number }>(
    "select invoice_line_id, concept, base, vat, total from credit_note_lines where credit_note_id = ? order by line_number",
    [creditNoteId],
  );
const invoiceLines = (invoiceId: string) =>
  rows<{ id: string; concept: string; base: number; vat: number; total: number }>(
    "select id, concept, base, vat, total from invoice_lines where invoice_id = ? order by line_number",
    [invoiceId],
  );
const failedAlerts = () => rows("select id from payment_alerts where kind = 'invoice_failed'");

async function ordinaryLine(invoiceId: string): Promise<{ id: string; total: number }> {
  const line = (await invoiceLines(invoiceId)).find((l) => l.concept === "ordinary_fee");
  if (!line) throw new Error("La factura debería tener una cuota ordinaria.");
  return line;
}

const rebate = (invoiceId: string, lines: { invoiceLineId: string; amount: number | string }[], reason = "Cuota corregida por la administración") =>
  issueManualCreditNote(db, staff(), { invoiceId, reason, lines }, NOW);

/* ------------------------------------------------------------------ */
/* Reversión del pago                                                  */
/* ------------------------------------------------------------------ */

describe("pago revertido después de facturado", () => {
  it("con la factura aceptada: nota por el total (anulación, código 2) y la deuda vuelve a deberse", async () => {
    const invoiceId = await invoiceLatePayment(db, sql);
    await accept(invoiceId);
    expect((await computeLotBalance(db, scope, TODAY)).total).toBe(0);

    expect(await voidPayment("KP-1", TOTAL)).toBe("reversed");
    const [request] = await requests();
    expect(request).toMatchObject({ origin: "payment_reversal", status: "pending", attempts: 0 });
    if (!request) throw new Error("debería haber solicitud");

    const processed = await processCreditNoteRequest(db, request.id, processOptions);
    expect(processed).toMatchObject({ status: "done", created: true });

    const [invoice] = await rows<{ subtotal: number; vat: number; total: number }>("select subtotal, vat, total from invoices where id = ?", [invoiceId]);
    const [note] = await notes();
    expect(note).toMatchObject({ invoice_id: invoiceId, origin: "payment_reversal", correction_code: "2", prefix: "NC", number: 1, dian_status: "draft" });
    expect(note).toMatchObject({ subtotal: invoice?.subtotal, vat: invoice?.vat, total: TOTAL });
    if (!note) throw new Error("debería haber nota");
    // Cada línea de la factura, acreditada completa, con su misma base e IVA.
    const credited = await noteLines(note.id);
    expect(credited.map((l) => [l.invoice_line_id, l.base, l.vat, l.total])).toEqual(
      (await invoiceLines(invoiceId)).map((l) => [l.id, l.base, l.vat, l.total]),
    );
    expect((await requests())[0]).toMatchObject({ status: "done", invoice_id: invoiceId });

    // La deuda del lote vuelve a quedar pendiente.
    expect((await computeLotBalance(db, scope, TODAY)).total).toBe(TOTAL);

    // Repetir la solicitud o la reversión no crea otra nota.
    expect(await processCreditNoteRequest(db, request.id, processOptions)).toMatchObject({ status: "done", created: false });
    expect(await voidPayment("KP-1", TOTAL)).toBe("duplicate");
    expect(await notes()).toHaveLength(1);
    expect(await requests()).toHaveLength(1);
  });

  it("antes de la aceptación: la solicitud espera, sin intentos ni alertas, y se emite cuando se acepta", async () => {
    const invoiceId = await invoiceLatePayment(db, sql);
    expect(await voidPayment("KP-1", TOTAL)).toBe("reversed");
    const [request] = await requests();
    if (!request) throw new Error("debería haber solicitud");

    expect(await processCreditNoteRequest(db, request.id, processOptions)).toMatchObject({ status: "waiting" });
    expect((await requests())[0]).toMatchObject({ status: "pending", attempts: 0 });
    expect(await notes()).toEqual([]);
    expect(await failedAlerts()).toEqual([]);

    // Al aceptarse la factura, el aviso vuelve a llegar a la solicitud que esperaba.
    await accept(invoiceId);
    const notified: string[] = [];
    const deps = invoicingJobDeps(db, { issuer: TEST_ISSUER, notifyCreditNote: async ({ requestId }) => void notified.push(requestId) });
    expect(await deps.releaseWaitingCreditNotes({ projectId: P1, invoiceId })).toBe(1);
    expect(notified).toEqual([request.id]);

    expect(await processCreditNoteRequest(db, request.id, processOptions)).toMatchObject({ status: "done", created: true });
    expect(await notes()).toMatchObject([{ invoice_id: invoiceId, correction_code: "2", total: TOTAL }]);
  });

  it("si la factura ya tenía una rebaja, la reversión acredita solo lo que queda (código 1)", async () => {
    const invoiceId = await invoiceLatePayment(db, sql);
    await accept(invoiceId);
    const line = await ordinaryLine(invoiceId);
    const manual = await rebate(invoiceId, [{ invoiceLineId: line.id, amount: 100_000 }]);
    await processCreditNoteRequest(db, manual.requestId, processOptions);

    expect(await voidPayment("KP-1", TOTAL)).toBe("reversed");
    const reversal = (await requests()).find((r) => r.origin === "payment_reversal");
    if (!reversal) throw new Error("debería haber solicitud de reversión");
    await processCreditNoteRequest(db, reversal.id, processOptions);
    expect((await notes()).map((n) => [n.origin, n.correction_code, n.total])).toEqual([
      ["manual_adjustment", "3", 100_000],
      ["payment_reversal", "1", TOTAL - 100_000],
    ]);
    // El saldo a favor de la rebaja deja de contar: el pago ya no existe.
    const balance = await computeLotBalance(db, scope, TODAY);
    expect(balance.credit).toBe(0);
    expect(balance.total).toBe(TOTAL);
  });
});

/* ------------------------------------------------------------------ */
/* Devolución de saldo a favor                                         */
/* ------------------------------------------------------------------ */

describe("devolución de saldo a favor", () => {
  /**
   * Laura abre tres intentos el 18/12 (el total, 500.000 y 600.000) y se aprueban
   * los tres: el primero paga todo y los otros dos quedan enteros como anticipo,
   * cada uno con su factura (una línea de anticipo) aceptada.
   */
  async function twoAdvances(): Promise<{ older: string; newer: string; invoices: string[] }> {
    for (const [reference, input] of [
      ["KP-1", { mode: "total" }],
      ["KP-2", { mode: "partial", amount: 500_000 }],
      ["KP-3", { mode: "partial", amount: 600_000 }],
    ] as const) {
      await createPaymentIntent(db, residentSession(), input, { today: TODAY, now: NOW, newReference: () => reference });
    }
    await approve("KP-1", TOTAL);
    // Cada pago en su propio momento: el saldo de KP-2 es el más antiguo.
    await approve("KP-2", 500_000, new Date(NOW.getTime() + 60_000));
    await approve("KP-3", 600_000, new Date(NOW.getTime() + 120_000));
    const ids = [await invoiceOf("KP-1"), await invoiceOf("KP-2"), await invoiceOf("KP-3")];
    for (const id of ids) await accept(id);
    const credits = await listLotCredits(db, scope);
    const older = credits.find((c) => c.available === 500_000)?.id;
    const newer = credits.find((c) => c.available === 600_000)?.id;
    if (!older || !newer) throw new Error("deberían quedar dos saldos a favor");
    return { older, newer, invoices: ids };
  }

  const refund = (creditId: string, amount: string, expectedAvailable: number) =>
    recordCreditRefund(
      db,
      staff(),
      creditRefundSchema.parse({ lotId: L1, creditId, amount, refundedOn: TODAY, method: "bank_transfer", reference: "TRF-001", expectedAvailable }),
      NOW,
    );

  it("parcial: nota por lo devuelto sobre los anticipos, empezando por el más antiguo", async () => {
    const { newer, invoices } = await twoAdvances();
    const [, kp2, kp3] = invoices;
    // Se devuelven 600.000 del saldo más reciente: 500.000 van sobre el anticipo más antiguo y 100.000 sobre el siguiente.
    const result = await refund(newer, "600.000", 600_000);
    expect(result.creditNoteRequestId).not.toBeNull();
    if (!result.creditNoteRequestId) return;

    const processed = await processCreditNoteRequest(db, result.creditNoteRequestId, processOptions);
    expect(processed).toMatchObject({ status: "done", created: true });
    const created = await notes();
    expect(created.map((n) => [n.invoice_id, n.origin, n.correction_code, n.total])).toEqual([
      [kp2, "credit_refund", "1", 500_000],
      [kp3, "credit_refund", "1", 100_000],
    ]);
    for (const note of created) {
      const lines = await noteLines(note.id);
      expect(lines.every((l) => l.concept === "advance_payment")).toBe(true);
      expect(lines.reduce((acc, l) => acc + l.base + l.vat, 0)).toBe(note.total);
      expect(note.subtotal + note.vat).toBe(note.total);
    }

    // Una segunda devolución (los 500.000 restantes) acredita lo que queda: 500.000 del anticipo de KP-3.
    const [olderCredit] = (await listLotCredits(db, scope)).filter((c) => c.available === 500_000);
    if (!olderCredit) throw new Error("debería quedar el saldo más antiguo");
    const second = await refund(olderCredit.id, "500.000", 500_000);
    if (!second.creditNoteRequestId) throw new Error("debería tener solicitud");
    await processCreditNoteRequest(db, second.creditNoteRequestId, processOptions);
    expect((await notes()).slice(2).map((n) => [n.invoice_id, n.total])).toEqual([[kp3, 500_000]]);
  });

  it("de un saldo a favor que viene de una rebaja: no lleva nota, porque la rebaja ya la tiene", async () => {
    const invoiceId = await invoiceLatePayment(db, sql);
    await accept(invoiceId);
    const manual = await rebate(invoiceId, [{ invoiceLineId: (await ordinaryLine(invoiceId)).id, amount: 50_000 }]);
    const result = await refund(manual.lotCreditId, "50.000", 50_000);
    expect(result.creditNoteRequestId).toBeNull();
    expect((await requests()).map((r) => r.origin)).toEqual(["manual_adjustment"]);
  });
});

/* ------------------------------------------------------------------ */
/* Rebaja desde el panel                                               */
/* ------------------------------------------------------------------ */

describe("rebaja de algo ya pagado y facturado", () => {
  it("parcial: ajuste inmutable, saldo a favor de origen rebaja y nota con código 3, con el IVA separado", async () => {
    const invoiceId = await invoiceLatePayment(db, sql);
    await accept(invoiceId);
    const line = await ordinaryLine(invoiceId);

    const result = await rebate(invoiceId, [{ invoiceLineId: line.id, amount: "100.000" }]);
    expect(result.total).toBe(100_000);

    const [adjustment] = await rows<{ id: string; kind: string; amount: number; fee_id: string | null; payment_id: string }>(
      "select id, kind, amount, fee_id, payment_id from adjustments where kind = 'credit_note'",
    );
    expect(adjustment).toMatchObject({ id: result.adjustmentId, amount: -100_000, fee_id: null, payment_id: await paymentIdOf(sql, "KP-1") });
    await expect(sql.query("update adjustments set amount = -1 where id = ?", [result.adjustmentId])).rejects.toThrow();

    const credit = (await listLotCredits(db, scope)).find((c) => c.id === result.lotCreditId);
    expect(credit).toMatchObject({ available: 100_000 });
    expect((await rows<{ adjustment_id: string }>("select adjustment_id from lot_credits where id = ?", [result.lotCreditId]))[0]).toEqual({
      adjustment_id: result.adjustmentId,
    });
    // Lo pagado no cambia: el lote sigue sin deber nada y tiene 100.000 a favor.
    const balance = await computeLotBalance(db, scope, TODAY);
    expect(balance.total).toBe(0);
    expect(balance.credit).toBe(100_000);
    expect(await rows("select id from payment_alerts where kind = 'credit'")).toHaveLength(1);

    expect(await processCreditNoteRequest(db, result.requestId, processOptions)).toMatchObject({ status: "done" });
    const [note] = await notes();
    // 100.000 / 1,19 = 84.033,61 → 84.034 de base; IVA 15.966.
    expect(note).toMatchObject({ origin: "manual_adjustment", correction_code: "3", subtotal: 84_034, vat: 15_966, total: 100_000 });
    if (!note) return;
    expect(await noteLines(note.id)).toEqual([{ invoice_line_id: line.id, concept: "ordinary_fee", base: 84_034, vat: 15_966, total: 100_000 }]);

    const actions = await rows<{ action: string }>("select action from audit_log where action in ('adjustment.created', 'lot_credit.created', 'credit_note.requested', 'credit_note.drafted') order by created_at");
    expect(new Set(actions.map((a) => a.action))).toEqual(new Set(["adjustment.created", "lot_credit.created", "credit_note.requested", "credit_note.drafted"]));
  });

  it("rechaza acreditar más del total de la línea, contando lo ya rebajado", async () => {
    const invoiceId = await invoiceLatePayment(db, sql);
    await accept(invoiceId);
    const line = await ordinaryLine(invoiceId);

    await expect(rebate(invoiceId, [{ invoiceLineId: line.id, amount: line.total + 1 }])).rejects.toThrow(UserError);
    await rebate(invoiceId, [{ invoiceLineId: line.id, amount: line.total - 48_000 }]);
    await expect(rebate(invoiceId, [{ invoiceLineId: line.id, amount: 48_001 }])).rejects.toThrow(UserError);
    await rebate(invoiceId, [{ invoiceLineId: line.id, amount: 48_000 }]);
    await expect(rebate(invoiceId, [{ invoiceLineId: line.id, amount: 1 }])).rejects.toThrow(UserError);

    expect(await rows("select id from adjustments where kind = 'credit_note'")).toHaveLength(2);
    expect((await computeLotBalance(db, scope, TODAY)).credit).toBe(line.total);
  });

  it("solo sobre una factura aceptada, y solo con rol admin", async () => {
    const invoiceId = await invoiceLatePayment(db, sql);
    const line = await ordinaryLine(invoiceId);
    await expect(rebate(invoiceId, [{ invoiceLineId: line.id, amount: 1_000 }])).rejects.toThrow(UserError);
    await accept(invoiceId);
    for (const role of ["consejo", "contador"] as const) {
      await expect(
        issueManualCreditNote(db, staff(role), { invoiceId, reason: "Cuota corregida por la administración", lines: [{ invoiceLineId: line.id, amount: 1_000 }] }, NOW),
      ).rejects.toThrow();
    }
    expect(await rows("select id from credit_note_requests")).toEqual([]);
  });

  it("dos rebajas simultáneas sobre la misma línea: solo una pasa", async () => {
    const invoiceId = await invoiceLatePayment(db, sql);
    await accept(invoiceId);
    const line = await ordinaryLine(invoiceId);
    const amount = line.total - 100_000; // las dos juntas superarían el total

    const lock = await sql.hold(`select id from lots where id = '${L1}' for update`);
    const running = Promise.allSettled([
      rebate(invoiceId, [{ invoiceLineId: line.id, amount }]),
      rebate(invoiceId, [{ invoiceLineId: line.id, amount }]),
    ]);
    try {
      await lock.waitForWaiters(2);
    } finally {
      await lock.release();
    }
    const results = await running;
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected");
    expect(rejected?.status === "rejected" && rejected.reason).toBeInstanceOf(UserError);
    expect(await rows("select id from adjustments where kind = 'credit_note'")).toHaveLength(1);
    expect(await rows("select amount from credit_note_request_lines")).toEqual([{ amount }]);
  });
});

/* ------------------------------------------------------------------ */
/* Alerta de 24 horas                                                  */
/* ------------------------------------------------------------------ */

describe("documentos sin respuesta de la DIAN", () => {
  it("más de 24 horas sin aceptarse ni rechazarse: una sola alerta por documento", async () => {
    const invoiceId = await invoiceLatePayment(db, sql);
    await accept(invoiceId);
    const manual = await rebate(invoiceId, [{ invoiceLineId: (await ordinaryLine(invoiceId)).id, amount: 10_000 }]);
    await processCreditNoteRequest(db, manual.requestId, processOptions);

    const stale = () => rows<{ reason: string }>("select reason from payment_alerts where kind = 'dian_stale' order by reason");
    // Los documentos se crean con la hora de la base; el barrido mira desde horas después.
    const at = (hours: number) => invoicingJobDeps(db, { issuer: TEST_ISSUER, now: () => new Date(Date.now() + hours * HOUR) });

    // A las 23 horas, nada.
    expect(await at(23).alertStaleDocuments(25)).toBe(0);
    // Pasadas las 24 horas, la nota crédito (la factura ya está aceptada).
    expect(await at(25).alertStaleDocuments(25)).toBe(1);
    expect(await stale()).toEqual([{ reason: "La nota crédito NC1 lleva más de 24 horas sin que la DIAN la acepte ni la rechace." }]);
    // Ni repetir el barrido ni resolver la alerta la abren otra vez.
    expect(await at(49).alertStaleDocuments(25)).toBe(0);
    await sql.query("update payment_alerts set reviewed_at = now(3), reviewed_by = ? where kind = 'dian_stale'", [ADMIN]);
    expect(await at(73).alertStaleDocuments(25)).toBe(0);
    expect(await stale()).toHaveLength(1);
  });

  it("también las facturas que siguen sin respuesta", async () => {
    const invoiceId = await invoiceLatePayment(db, sql);
    expect(invoiceId).toBeTruthy();
    const deps = invoicingJobDeps(db, { issuer: TEST_ISSUER, now: () => new Date(Date.now() + 25 * HOUR) });
    expect(await deps.alertStaleDocuments(25)).toBe(1);
    expect(await deps.alertStaleDocuments(25)).toBe(0);
    expect(await rows("select id from payment_alerts where kind = 'dian_stale'")).toHaveLength(1);
  });
});

/* ------------------------------------------------------------------ */
/* XML                                                                 */
/* ------------------------------------------------------------------ */

describe("XML de la nota crédito", () => {
  it.skipIf(!hasXmllint())("firmado, es válido contra los XSD de UBL 2.1 con las extensiones DIAN", async () => {
    const invoiceId = await invoiceLatePayment(db, sql);
    const signing = { config, issuer: TEST_ISSUER, piiKeyring: TEST_PII_KEYRING, now: NOW };
    await signInvoice(db, staff(), invoiceId, signing);
    await sql.query("update invoices set dian_status = 'accepted' where id = ?", [invoiceId]);

    const manual = await rebate(invoiceId, [{ invoiceLineId: (await ordinaryLine(invoiceId)).id, amount: 100_000 }]);
    const processed = await processCreditNoteRequest(db, manual.requestId, processOptions);
    if (processed.status !== "done") throw new Error("debería crear la nota");
    const [creditNoteId] = processed.creditNoteIds;
    if (!creditNoteId) throw new Error("debería haber nota");

    const signed = await signCreditNote(db, staff(), creditNoteId, { ...signing, now: LATER });
    expect(signed.cude).toMatch(/^[0-9a-f]{96}$/);
    const [document] = await rows<{ content: string }>("select content from credit_note_documents where kind = 'signed_xml'");
    if (!document) throw new Error("debería guardar el XML firmado");
    const xml = Buffer.isBuffer(document.content) ? document.content.toString("utf8") : String(document.content);
    const validation = validateCreditNoteXsd(xml);
    expect(validation.errors).toEqual([]);
    expect(validation.ok).toBe(true);
    expect(xml).toContain("<cbc:CreditNoteTypeCode>91</cbc:CreditNoteTypeCode>");
    expect(xml).toContain('schemeName="CUDE-SHA384"');
    expect(xml).toContain("<cac:BillingReference>");
    // La referencia a la factura lleva su CUFE.
    const [invoice] = await rows<{ cufe: string }>("select cufe from invoices where id = ?", [invoiceId]);
    expect(xml).toContain(`schemeName="CUFE-SHA384">${invoice?.cufe}</cbc:UUID>`);
  });
});
