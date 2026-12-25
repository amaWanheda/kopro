import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { creditApplicationPreviewSchema, creditApplicationSchema, creditCancellationSchema } from "@/lib/validation/lot-credits";
import {
  insertFine,
  insertRange,
  insertVatRate,
  invoiceLatePayment,
  storeResidentDocument,
  TEST_DIAN_ENV,
  TEST_ISSUER,
  TEST_PII_KEYRING,
  testSigningCertificate,
} from "@/test/invoicing-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { ADMIN, L1, NOW, OCT, P1, R1, residentSession, seedPaymentsFixture, TODAY, TOTAL } from "@/test/payments-fixture";
import { paymentIdOf } from "@/test/invoicing-fixture";
import { EVENTS_SECRET, signedWompiEvent, wompiTransaction } from "@/test/wompi-webhook";

import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { UserError } from "../errors";
import { invoiceRequest, invoicingJobDeps, type JobStep } from "../jobs/invoicing";
import { applyLotCredit, cancelCreditMovement, type CreditApplicationPreview, listLotCredits, previewCreditApplication } from "../lot-credits";
import { createPaymentIntent } from "../payments/intents";
import { handleWompiWebhook, reversePayment } from "../payments/webhook";

import { APPLICATION_REVERSAL_NOTE, enqueueApplicationReversalCreditNotes, issueManualCreditNote, processCreditNoteRequest } from "./credit-notes";
import { type DianConfig, loadDianConfig } from "./dian-env";
import { processInvoiceRequest } from "./requests";
import { signInvoice } from "./signing";
import { hasXmllint, validateInvoiceXsd } from "./ubl/xsd-validate";

/**
 * Factura de la aplicación de un saldo a favor de origen rebaja: una por
 * aplicación, con lo aplicado a cada cuota (IVA incluido) y medio de pago
 * «instrumento no definido» (código 1). El saldo de origen anticipo no se
 * factura al aplicarse. Nada sale a la DIAN: la aceptación se simula en la base.
 */

const shared = sharedTestDb();
let sql: TestSql;
let db: Db;
const rows = async <T = Record<string, unknown>>(statement: string, params: unknown[] = []) =>
  (await sql.query<T>(statement, params)).rows;

const staff = (): ProjectSession => ({ authUserId: ADMIN, userName: "Ana", role: "admin", projectId: P1, projectName: "Proyecto A" });
const scope = { projectId: P1, lotId: L1 };
const ENE = "40000000-0000-4000-8000-000000000013";
const FINE = "40000000-0000-4000-8000-0000000000f1";
/** 22/12/2026: el día de la aplicación. */
const D22 = new Date("2026-12-22T15:00:00.000Z");
const LATER = new Date("2026-12-23T15:00:00.000Z");
const options = { issuer: TEST_ISSUER, piiKeyring: TEST_PII_KEYRING, now: LATER };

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

async function accept(invoiceId: string): Promise<void> {
  await sql.query(
    "update invoices set cufe = repeat('a', 96), issue_date = '2026-12-18', issued_at = '2026-12-18 15:00:00.000', dian_status = 'accepted' where id = ?",
    [invoiceId],
  );
}

/** Enero de 2027 (vence el 1/1), generada el 20/12: la cuota a la que se aplica el saldo. */
async function insertJanuary(): Promise<void> {
  await sql.exec(`insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by, created_at) values
    ('${ENE}', '${P1}', '${L1}', '2027-01-01', 'ordinary', 348000, 'Acta 12', '${ADMIN}', '2026-12-20 12:00:00')`);
}

async function lineOf(invoiceId: string, feeId: string): Promise<string> {
  const [line] = await rows<{ id: string }>(
    "select id from invoice_lines where invoice_id = ? and fee_id = ? and concept <> 'late_interest'",
    [invoiceId, feeId],
  );
  if (!line) throw new Error("La factura debería tener la línea de esa cuota.");
  return line.id;
}

/** Laura paga todo el 18/12, la DIAN acepta la factura y la administración rebaja `amount` de octubre: saldo a favor de rebaja. */
async function rebateCredit(amount: number): Promise<string> {
  const invoiceId = await invoiceLatePayment(db, sql);
  await accept(invoiceId);
  const { lotCreditId } = await issueManualCreditNote(
    db,
    staff(),
    { invoiceId, reason: "Cuota de octubre corregida por la administración", lines: [{ invoiceLineId: await lineOf(invoiceId, OCT), amount }] },
    NOW,
  );
  return lotCreditId;
}

const preview = (creditId: string, amount: string) =>
  previewCreditApplication(db, staff(), creditApplicationPreviewSchema.parse({ lotId: L1, creditId, amount }), D22);

const apply = (plan: CreditApplicationPreview, amount: string, at = D22) =>
  applyLotCredit(
    db,
    staff(),
    creditApplicationSchema.parse({
      lotId: L1,
      creditId: plan.creditId,
      amount,
      expected: plan.lines.map((l) => ({ feeId: l.feeId, interest: l.interest, capital: l.capital })),
    }),
    at,
  );

async function applyCredit(creditId: string, amount: string) {
  return apply(await preview(creditId, amount), amount);
}

const applicationInvoices = () =>
  rows<{ id: string; payment_id: string | null; credit_application_id: string; resident_id: string; subtotal: number; vat: number; total: number }>(
    "select id, payment_id, credit_application_id, resident_id, subtotal, vat, total from invoices where credit_application_id is not null order by number",
  );
const linesOf = (invoiceId: string) =>
  rows<{ concept: string; fee_id: string; payment_id: string | null; credit_application_id: string; description: string; base: number; vat: number; total: number }>(
    "select concept, fee_id, payment_id, credit_application_id, description, base, vat, total from invoice_lines where invoice_id = ? order by line_number",
    [invoiceId],
  );
const applied = (movementId: string) =>
  rows<{ fee_id: string; interest: number; capital: number }>(
    "select fee_id, interest, capital from lot_credit_applications where movement_id = ? order by fee_id",
    [movementId],
  );

/* ------------------------------------------------------------------ */
/* Pruebas                                                             */
/* ------------------------------------------------------------------ */

describe("aplicación de un saldo a favor de origen rebaja", () => {
  it("deja una solicitud en su transacción y se factura lo aplicado: una línea por cuota con su periodo, medio «instrumento no definido»", async () => {
    const creditId = await rebateCredit(100_000);
    await insertJanuary();

    const result = await applyCredit(creditId, "100.000");
    expect(result.invoiceRequestId).not.toBeNull();
    expect(await rows("select status, attempts from invoice_requests where credit_application_id = ?", [result.movementId])).toEqual([
      { status: "pending", attempts: 0 },
    ]);
    // La aplicación queda en audit_log con su solicitud.
    const [audit] = await rows<{ after: { invoiceRequestId: string } }>("select `after` from audit_log where action = 'lot_credit.applied'");
    expect(audit?.after.invoiceRequestId).toBe(result.invoiceRequestId);

    const processed = await processInvoiceRequest(db, result.invoiceRequestId, options);
    expect(processed.created).toBe(true);
    const [invoice] = await applicationInvoices();
    expect(invoice).toMatchObject({ id: processed.invoiceId, payment_id: null, credit_application_id: result.movementId, resident_id: R1, total: 100_000 });
    // IVA incluido: 100.000 / 1,19 → base 84.034, IVA 15.966.
    expect(invoice).toMatchObject({ subtotal: 84_034, vat: 15_966 });
    const lines = await linesOf(processed.invoiceId);
    expect(lines).toEqual([
      {
        concept: "ordinary_fee",
        fee_id: ENE,
        payment_id: null,
        credit_application_id: result.movementId,
        description: expect.stringContaining("periodo de origen") as unknown as string,
        base: 84_034,
        vat: 15_966,
        total: 100_000,
      },
    ]);
    expect(lines[0]?.description).toMatch(/enero/i);
    expect(await rows("select id from audit_log where action = 'invoice.drafted' and entity_id = ?", [processed.invoiceId])).toHaveLength(1);
  });

  it("una aplicación parcial en dos cuotas: una factura con una línea por cuota, y otra factura por la segunda aplicación", async () => {
    const creditId = await rebateCredit(300_000);
    // Multa de diciembre cargada después del pago (vencida, sin mora) y enero: dos cuotas a las que aplicar.
    await insertFine(sql, { id: FINE, period: "2026-12-01", createdAt: "2026-12-19 12:00:00.000" });
    await insertJanuary();

    const first = await applyCredit(creditId, "200.000");
    const firstApplied = await applied(first.movementId);
    expect(firstApplied).toHaveLength(2);
    expect(firstApplied.reduce((acc, a) => acc + a.interest + a.capital, 0)).toBe(200_000);
    expect((await listLotCredits(db, scope)).find((c) => c.id === creditId)?.available).toBe(100_000);

    const invoiceA = (await processInvoiceRequest(db, first.invoiceRequestId, options)).invoiceId;
    const linesA = await linesOf(invoiceA);
    // Exactamente lo aplicado, cuota por cuota (mora en su línea, si la hubo), con su periodo de origen.
    const expected = firstApplied.flatMap((a) => [
      ...(a.interest > 0 ? [{ fee: a.fee_id, concept: "late_interest", total: a.interest }] : []),
      ...(a.capital > 0 ? [{ fee: a.fee_id, total: a.capital }] : []),
    ]);
    expect(linesA.map((l) => ({ fee: l.fee_id, total: l.total })).sort((x, y) => x.fee.localeCompare(y.fee))).toEqual(
      expected.map((e) => ({ fee: e.fee, total: e.total })).sort((x, y) => x.fee.localeCompare(y.fee)),
    );
    expect(new Set(linesA.map((l) => l.concept))).toEqual(new Set(["fine", "ordinary_fee"]));
    expect(linesA.every((l) => l.description.includes("periodo de origen") && l.base + l.vat === l.total)).toBe(true);

    // Lo que queda (100.000) se aplica después: otra factura, solo con lo de esa aplicación.
    const second = await applyCredit(creditId, "100.000");
    const invoiceB = (await processInvoiceRequest(db, second.invoiceRequestId, options)).invoiceId;
    expect(invoiceB).not.toBe(invoiceA);
    expect((await linesOf(invoiceB)).reduce((acc, l) => acc + l.total, 0)).toBe(100_000);
    expect((await applicationInvoices()).map((i) => [i.credit_application_id, i.total])).toEqual([
      [first.movementId, 200_000],
      [second.movementId, 100_000],
    ]);
  });

  it("reprocesar no duplica: la misma solicitud devuelve su factura, y la base no admite otra factura ni otra línea de la aplicación", async () => {
    const creditId = await rebateCredit(100_000);
    await insertJanuary();
    const { movementId, invoiceRequestId } = await applyCredit(creditId, "100.000");
    const first = await processInvoiceRequest(db, invoiceRequestId, options);
    expect(await processInvoiceRequest(db, invoiceRequestId, options)).toMatchObject({ invoiceId: first.invoiceId, created: false });

    // Volver a pedirla devuelve la misma solicitud (idempotente por aplicación).
    const { enqueueApplicationInvoiceRequest } = await import("./requests");
    expect(await enqueueApplicationInvoiceRequest(db, { ...scope, movementId })).toBe(invoiceRequestId);
    expect(await rows("select id from invoice_requests where credit_application_id = ?", [movementId])).toHaveLength(1);

    // Una línea repetida de la misma aplicación y cuota la rechaza la base.
    await expect(
      sql.query(
        `insert into invoice_lines (id, project_id, invoice_id, credit_application_id, line_number, concept, fee_id, description, base, vat_rate_pct, vat, total)
         values (uuid(), ?, ?, ?, 9, 'ordinary_fee', ?, 'Repetida', 84034, '19.00', 15966, 100000)`,
        [P1, first.invoiceId, movementId, ENE],
      ),
    ).rejects.toThrow(/Duplicate|duplicad/i);
    expect(await applicationInvoices()).toHaveLength(1);

    // El barrido ya no la ve pendiente.
    expect(await invoicingJobDeps(db, { issuer: TEST_ISSUER, piiKeyring: TEST_PII_KEYRING }).listPendingRequests(25)).toEqual([]);
  });

  it("dos procesos a la vez sobre la misma solicitud (hold()): una sola factura", async () => {
    const creditId = await rebateCredit(100_000);
    await insertJanuary();
    const { invoiceRequestId } = await applyCredit(creditId, "100.000");
    if (!invoiceRequestId) throw new Error("debería haber solicitud");

    const lock = await sql.hold(`select id from invoice_requests where id = '${invoiceRequestId}' for update`);
    const running = Promise.all([processInvoiceRequest(db, invoiceRequestId, options), processInvoiceRequest(db, invoiceRequestId, options)]);
    try {
      await lock.waitForWaiters(2);
    } finally {
      await lock.release();
    }
    const results = await running;
    expect(results.map((r) => r.created).sort()).toEqual([false, true]);
    expect(new Set(results.map((r) => r.invoiceId)).size).toBe(1);
    expect(await applicationInvoices()).toHaveLength(1);
  });

  it("dos aplicaciones a la vez del mismo saldo (hold()): solo una pasa y solo ella deja solicitud", async () => {
    const creditId = await rebateCredit(100_000);
    await insertJanuary();
    const plan = await preview(creditId, "100.000");

    const lock = await sql.hold(`select id from projects where id = '${P1}' for update`);
    const running = Promise.allSettled([apply(plan, "100.000"), apply(plan, "100.000")]);
    try {
      await lock.waitForWaiters(2);
    } finally {
      await lock.release();
    }
    const results = await running;
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected");
    expect(rejected?.status === "rejected" && rejected.reason).toBeInstanceOf(UserError);
    expect(await rows("select id from invoice_requests where credit_application_id is not null")).toHaveLength(1);
  });

  it("Inngest: la función de la solicitud crea, firma, envía y consulta, como la de un pago", async () => {
    const log: string[] = [];
    const step: JobStep = {
      run: async (id, fn) => {
        log.push(id);
        return fn();
      },
      sleep: async (id) => void log.push(id),
    };
    const ref = { projectId: P1, invoiceId: "60000000-0000-4000-8000-0000000000aa" };
    const calls: string[] = [];
    const deps = {
      ...invoicingJobDeps(db),
      isConfigured: () => true,
      createInvoice: async () => {
        throw new Error("no se usa: la solicitud no es de un pago");
      },
      processRequest: async () => (calls.push("processRequest"), ref),
      sign: async () => void calls.push("sign"),
      send: async () => (calls.push("send"), "accepted" as const),
      releaseWaitingCreditNotes: async () => 0,
      attachDocument: async () => void calls.push("attach"),
      deliverDocument: async () => (calls.push("deliver"), "delivered" as const),
    };
    expect(await invoiceRequest({ projectId: P1, requestId: "70000000-0000-4000-8000-0000000000aa" }, step, deps)).toEqual({
      status: "accepted",
      invoiceId: ref.invoiceId,
    });
    expect(calls).toEqual(["processRequest", "sign", "send", "attach", "deliver"]);
    expect(log).toEqual(["process-invoice-request", "sign-invoice", "send-invoice", "attach-document", "deliver-document", "release-credit-notes"]);
  });

  it("sin cédula, la factura no se crea, la solicitud suma un intento y se abre una sola alerta (la aplicación sigue en pie)", async () => {
    const creditId = await rebateCredit(100_000);
    await insertJanuary();
    const { movementId, invoiceRequestId } = await applyCredit(creditId, "100.000");
    await sql.query("update residents set document_encrypted = null where id = ?", [R1]);

    await expect(processInvoiceRequest(db, invoiceRequestId, options)).rejects.toThrow();
    await expect(processInvoiceRequest(db, invoiceRequestId, options)).rejects.toThrow();
    expect(await rows("select status, attempts from invoice_requests where id = ?", [invoiceRequestId])).toEqual([{ status: "pending", attempts: 2 }]);
    const alerts = await rows<{ reason: string; payment_id: string | null }>("select reason, payment_id from payment_alerts where kind = 'invoice_failed'");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ payment_id: null, reason: expect.stringContaining("de la aplicación de saldo a favor") as unknown as string });
    expect(await applied(movementId)).toHaveLength(1);
  });

  it("una aplicación ya facturable no se anula", async () => {
    const creditId = await rebateCredit(100_000);
    await insertJanuary();
    const { movementId } = await applyCredit(creditId, "100.000");
    await expect(
      cancelCreditMovement(db, staff(), creditCancellationSchema.parse({ lotId: L1, movementId, reason: "Se aplicó por error" }), D22),
    ).rejects.toThrow("Esta aplicación ya tiene su factura electrónica");
  });

  it.skipIf(!hasXmllint())("firmada, la factura es válida contra los XSD y lleva el medio de pago 1, sin PSE", async () => {
    const creditId = await rebateCredit(100_000);
    await insertJanuary();
    const { invoiceRequestId } = await applyCredit(creditId, "100.000");
    const { invoiceId } = await processInvoiceRequest(db, invoiceRequestId, options);
    await signInvoice(db, staff(), invoiceId, { config, issuer: TEST_ISSUER, piiKeyring: TEST_PII_KEYRING, now: LATER });

    const [document] = await rows<{ content: string }>("select content from invoice_documents where invoice_id = ? and kind = 'signed_xml'", [invoiceId]);
    if (!document) throw new Error("debería guardar el XML firmado");
    const xml = String(document.content);
    const validation = validateInvoiceXsd(xml);
    expect(validation.errors).toEqual([]);
    expect(validation.ok).toBe(true);
    expect(xml).toMatch(/<cac:PaymentMeans>\s*<cbc:ID>1<\/cbc:ID>\s*<cbc:PaymentMeansCode>1<\/cbc:PaymentMeansCode>/);
    expect(xml).not.toContain("<cbc:PaymentMeansCode>47</cbc:PaymentMeansCode>");
    expect(xml).toContain("Pagado con saldo a favor del lote");
  });
});

describe("aplicación de un saldo a favor de origen anticipo", () => {
  /** Laura abre dos intentos (el total y 500.000) y se aprueban los dos: el segundo queda entero como anticipo. */
  async function advanceCredit(): Promise<string> {
    const intents = [
      ["KP-1", { mode: "total" }, TOTAL],
      ["KP-2", { mode: "partial", amount: 500_000 }, 500_000],
    ] as const;
    for (const [reference, input] of intents) {
      await createPaymentIntent(db, residentSession(), input, { today: TODAY, now: NOW, newReference: () => reference });
    }
    for (const [reference, , amount] of intents) {
      const tx = wompiTransaction({ id: `tx-${reference}`, reference, amountInCents: amount * 100, createdAt: NOW, finalizedAt: NOW });
      expect(
        await handleWompiWebhook(db, signedWompiEvent({ ...tx, status: "APPROVED" }, { timestamp: Math.floor(NOW.getTime() / 1000) }), null, {
          eventsSecret: EVENTS_SECRET,
          environment: "sandbox",
          getTransaction: async (id: string) => (id === tx.id ? tx : null),
        }),
      ).toBe(200);
    }
    const [credit] = await listLotCredits(db, scope);
    if (!credit) throw new Error("debería quedar un anticipo");
    return credit.id;
  }

  it("no se factura al aplicarse (ya se facturó en su pago), y la base no admite una solicitud para él", async () => {
    const creditId = await advanceCredit();
    await insertJanuary();
    const result = await applyCredit(creditId, "300.000");
    expect(result.invoiceRequestId).toBeNull();
    expect(await rows("select id from invoice_requests where credit_application_id is not null")).toEqual([]);
    expect(await rows("select id from invoice_requests")).toHaveLength(2);

    await expect(
      sql.query("insert into invoice_requests (id, project_id, lot_id, credit_application_id) values (uuid(), ?, ?, ?)", [P1, L1, result.movementId]),
    ).rejects.toThrow(/saldo a favor de origen rebaja/);
  });
});

/* ------------------------------------------------------------------ */
/* Reversión del pago rebajado                                         */
/* ------------------------------------------------------------------ */

describe("reversión del pago cuya rebaja dejó un saldo a favor ya aplicado y facturado", () => {
  const voidKp1 = (notified: string[] = []) =>
    reversePayment(
      db,
      { ...wompiTransaction({ id: "tx-KP-1", reference: "KP-1", amountInCents: TOTAL * 100 }), status: "voided" },
      async ({ requestId }) => void notified.push(requestId),
    );
  const noteOptions = { issuer: TEST_ISSUER, now: LATER };

  /** Aplica `amount` del saldo de rebaja, crea su factura y la DIAN la acepta (simulado). */
  async function invoicedApplication(creditId: string, amount: string, acceptIt = true) {
    const { movementId, invoiceRequestId } = await applyCredit(creditId, amount);
    if (!invoiceRequestId) throw new Error("debería pedir factura");
    const { invoiceId } = await processInvoiceRequest(db, invoiceRequestId, options);
    if (acceptIt) await accept(invoiceId);
    return { movementId, invoiceId };
  }

  const applicationRequests = () =>
    rows<{ id: string; credit_application_id: string; status: string; payment_id: string }>(
      "select id, credit_application_id, status, payment_id from credit_note_requests where origin = 'application_reversal' order by created_at, id",
    );

  it("con una aplicación facturada: además de la nota del pago, una nota de anulación (concepto 2) por el total de su factura", async () => {
    const creditId = await rebateCredit(100_000);
    await insertJanuary();
    const app = await invoicedApplication(creditId, "100.000");

    const notified: string[] = [];
    expect(await voidKp1(notified)).toBe("reversed");
    const requests = await applicationRequests();
    expect(requests).toEqual([
      expect.objectContaining({ credit_application_id: app.movementId, status: "pending", payment_id: await paymentIdOf(sql, "KP-1") }),
    ]);
    // Se avisa a Inngest de las dos solicitudes después del commit: la del pago y la de la aplicación.
    expect(notified).toHaveLength(2);
    expect(notified).toContain(requests[0]?.id);

    const processed = await processCreditNoteRequest(db, requests[0]?.id, noteOptions);
    expect(processed).toMatchObject({ status: "done", created: true });
    const notes = await rows("select invoice_id, origin, correction_code, note, total from credit_notes where origin = 'application_reversal'");
    expect(notes).toEqual([
      { invoice_id: app.invoiceId, origin: "application_reversal", correction_code: "2", note: APPLICATION_REVERSAL_NOTE, total: 100_000 },
    ]);
    // La nota del propio pago sigue su camino, aparte.
    expect(await rows("select status from credit_note_requests where origin = 'payment_reversal'")).toEqual([{ status: "pending" }]);
  });

  it("con dos aplicaciones facturadas: una nota de anulación por cada factura de aplicación", async () => {
    const creditId = await rebateCredit(100_000);
    await insertJanuary();
    const first = await invoicedApplication(creditId, "60.000");
    const second = await invoicedApplication(creditId, "40.000");

    await voidKp1();
    const requests = await applicationRequests();
    expect(requests.map((r) => r.credit_application_id).sort()).toEqual([first.movementId, second.movementId].sort());
    for (const request of requests) await processCreditNoteRequest(db, request.id, noteOptions);
    const notes = await rows<{ invoice_id: string; total: number; correction_code: string }>(
      "select invoice_id, total, correction_code from credit_notes where origin = 'application_reversal' order by total desc",
    );
    expect(notes).toEqual([
      { invoice_id: first.invoiceId, total: 60_000, correction_code: "2" },
      { invoice_id: second.invoiceId, total: 40_000, correction_code: "2" },
    ]);
  });

  it("con la factura de aplicación aún sin crear o sin aceptar: la solicitud espera y se emite cuando la DIAN la acepta", async () => {
    const creditId = await rebateCredit(100_000);
    await insertJanuary();
    const { movementId, invoiceRequestId } = await applyCredit(creditId, "100.000");
    if (!invoiceRequestId) throw new Error("debería pedir factura");

    await voidKp1();
    const [request] = await applicationRequests();
    if (!request) throw new Error("debería dejar la solicitud aunque la factura aún no exista");
    expect(await processCreditNoteRequest(db, request.id, noteOptions)).toMatchObject({
      status: "waiting",
      reason: "En espera: la factura de la aplicación aún no se ha creado.",
    });

    const { invoiceId } = await processInvoiceRequest(db, invoiceRequestId, options);
    expect(await processCreditNoteRequest(db, request.id, noteOptions)).toMatchObject({ status: "waiting" });
    expect(await rows("select id from credit_notes where origin = 'application_reversal'")).toEqual([]);

    await accept(invoiceId);
    expect(await processCreditNoteRequest(db, request.id, noteOptions)).toMatchObject({ status: "done", created: true });
    expect(await rows("select invoice_id, total from credit_notes where origin = 'application_reversal'")).toEqual([
      { invoice_id: invoiceId, total: 100_000 },
    ]);
    expect(await rows("select status, attempts from credit_note_requests where credit_application_id = ?", [movementId])).toEqual([
      { status: "done", attempts: 1 },
    ]);
  });

  it("reprocesar no duplica: ni la reversión repetida, ni la solicitud, ni la nota", async () => {
    const creditId = await rebateCredit(100_000);
    await insertJanuary();
    const app = await invoicedApplication(creditId, "100.000");

    await voidKp1();
    expect(await voidKp1()).toBe("duplicate");
    const [request] = await applicationRequests();
    if (!request) throw new Error("debería haber solicitud");
    // Volver a pedirla dentro de una transacción devuelve la misma solicitud.
    const again = await db.transaction((tx) => enqueueApplicationReversalCreditNotes(tx, { ...scope, paymentId: request.payment_id }));
    expect(again).toEqual([request.id]);
    expect(await applicationRequests()).toHaveLength(1);

    const first = await processCreditNoteRequest(db, request.id, noteOptions);
    const second = await processCreditNoteRequest(db, request.id, noteOptions);
    expect(first).toMatchObject({ status: "done", created: true });
    expect(second).toEqual({ ...first, created: false });
    expect(await rows("select id from credit_notes where invoice_id = ?", [app.invoiceId])).toHaveLength(1);
    expect(await rows("select id from audit_log where action = 'credit_note.requested' and entity_id = ?", [request.id])).toHaveLength(1);
  });
});
