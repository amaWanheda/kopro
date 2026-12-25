import { beforeEach, describe, expect, it } from "vitest";

import { creditApplicationPreviewSchema, creditApplicationSchema } from "@/lib/validation/lot-credits";
import {
  fixIssue,
  insertRange,
  insertVatRate,
  invoiceRequestIdOf,
  LAURA_DOCUMENT,
  paymentIdOf,
  storeResidentDocument,
  TEST_DIAN_ENV,
  TEST_ISSUER,
  TEST_PII_KEYRING,
} from "@/test/invoicing-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { ADMIN, L1, NOW, P1, R1, residentSession, seedPaymentsFixture, TODAY, TOTAL } from "@/test/payments-fixture";
import { hasXmllint, validateAgainstXsd } from "@/test/ubl-xsd";
import { EVENTS_SECRET, signedWompiEvent, wompiTransaction } from "@/test/wompi-webhook";

import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { applyLotCredit, previewCreditApplication } from "../lot-credits";
import { createPaymentIntent } from "../payments/intents";
import { handleWompiWebhook } from "../payments/webhook";

import { loadDianConfig } from "./dian-env";
import { InvoicingError } from "./errors";
import {
  ADVANCE_LINE_DESCRIPTION,
  type InvoiceRequestOptions,
  processInvoiceRequest,
  processPendingInvoiceRequests,
} from "./requests";
import { splitVat } from "./tax";
import { buildInvoiceXml } from "./ubl/build";

const shared = sharedTestDb();
let sql: TestSql;
let db: Db;
const rows = async <T = Record<string, unknown>>(statement: string, params: unknown[] = []) =>
  (await sql.query<T>(statement, params)).rows;
const count = async (table: string, where = "1") =>
  Number((await rows<{ n: number }>(`select count(*) as n from ${table} where ${where}`))[0]?.n);

const staff: ProjectSession = { authUserId: ADMIN, userName: "Ana", role: "admin", projectId: P1, projectName: "Proyecto A" };
const options: InvoiceRequestOptions = { issuer: TEST_ISSUER, piiKeyring: TEST_PII_KEYRING, now: NOW };

/** Intereses de mora de Laura el 18/12/2026 (oct, nov, dic) y la cuota ordinaria. */
const INTEREST = { oct: 16_600, nov: 10_002, dic: 3_618 };
const FEE = 348_000;
const ENE = "40000000-0000-4000-8000-000000000013";

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  await insertVatRate(sql);
  await storeResidentDocument(sql);
});

const withRange = () => insertRange(sql, { prefix: "SETP", from: 990_000_000, to: 995_000_000, validFrom: "2019-01-19", validTo: "2030-01-19" });

/** Aprueba por Wompi (PSE) el intento `reference` el 18/12/2026. */
async function approve(reference: string, amount: number): Promise<string> {
  const tx = wompiTransaction({ id: `tx-${reference}`, reference, amountInCents: amount * 100, createdAt: NOW, finalizedAt: NOW });
  const status = await handleWompiWebhook(
    db,
    signedWompiEvent({ ...tx, status: "APPROVED" }, { timestamp: Math.floor(NOW.getTime() / 1000) }),
    null,
    { eventsSecret: EVENTS_SECRET, environment: "sandbox", getTransaction: async (id: string) => (id === tx.id ? tx : null) },
  );
  expect(status).toBe(200);
  return paymentIdOf(sql, reference);
}

const intent = (input: { mode: "total" } | { mode: "partial"; amount: number }, reference: string) =>
  createPaymentIntent(db, residentSession(), input, { today: TODAY, now: NOW, newReference: () => reference });

/** Abono parcial de 400.000 el 18/12: toda la mora y luego capital, desde octubre. */
async function partialPayment(): Promise<string> {
  await intent({ mode: "partial", amount: 400_000 }, "KP-1");
  return approve("KP-1", 400_000);
}

/**
 * Dos intentos el mismo día: el abono de 400.000 y el total (`TOTAL`). Al aprobarse
 * los dos, el segundo paga lo que quedaba y le sobran 400.000: saldo a favor.
 */
async function overpayment(): Promise<{ partial: string; total: string }> {
  await intent({ mode: "partial", amount: 400_000 }, "KP-1");
  await intent({ mode: "total" }, "KP-2");
  const partial = await approve("KP-1", 400_000);
  const total = await approve("KP-2", TOTAL);
  return { partial, total };
}

const process = async (paymentId: string, opts: InvoiceRequestOptions = {}) =>
  processInvoiceRequest(db, await invoiceRequestIdOf(sql, paymentId), { ...options, ...opts });

type Line = { line_number: number; concept: string; fee_id: string | null; description: string; base: number; vat: number; total: number };
const linesOf = (invoiceId: string) =>
  rows<Line>(
    "select line_number, concept, fee_id, description, base, vat, total from invoice_lines where invoice_id = ? order by line_number",
    [invoiceId],
  );

describe("la transacción del pago solo deja la solicitud pendiente", () => {
  it("pago + comprobante + imputación + una solicitud pending, sin factura ni numeración", async () => {
    const paymentId = await partialPayment();
    expect(await count("receipts", `payment_id = '${paymentId}'`)).toBe(1);
    expect(await count("payment_allocations", `payment_id = '${paymentId}'`)).toBe(3);
    expect(
      await rows("select project_id, lot_id, payment_id, status, invoice_id, attempts, last_error from invoice_requests"),
    ).toEqual([{ project_id: P1, lot_id: L1, payment_id: paymentId, status: "pending", invoice_id: null, attempts: 0, last_error: null }]);
    expect(await count("invoices")).toBe(0);
  });
});

describe("processInvoiceRequest: la factura de cada pago", () => {
  it("pago parcial con mora: líneas en el orden de la imputación (mora y luego capital, desde la cuota más antigua)", async () => {
    await withRange();
    const paymentId = await partialPayment();
    const result = await process(paymentId);
    expect(result).toMatchObject({ prefix: "SETP", number: 990_000_000, created: true });

    const capitalNov = 400_000 - (INTEREST.oct + INTEREST.nov + INTEREST.dic) - FEE;
    const lines = await linesOf(result.invoiceId);
    expect(lines.map((l) => [l.concept, l.description, l.total])).toEqual([
      ["late_interest", "Intereses de mora · Cuota ordinaria · periodo de origen: octubre de 2026", INTEREST.oct],
      ["late_interest", "Intereses de mora · Cuota ordinaria · periodo de origen: noviembre de 2026", INTEREST.nov],
      ["late_interest", "Intereses de mora · Cuota ordinaria · periodo de origen: diciembre de 2026", INTEREST.dic],
      ["ordinary_fee", "Cuota ordinaria · periodo de origen: octubre de 2026", FEE],
      ["ordinary_fee", "Cuota ordinaria · periodo de origen: noviembre de 2026", capitalNov],
    ]);
    // IVA incluido, separado línea por línea con tax.ts.
    for (const l of lines) expect({ base: l.base, vat: l.vat }).toEqual(splitVat(l.total, "19.00"));

    const [invoice] = await rows<Record<string, unknown>>(
      "select payment_id, resident_id, lot_id, dian_status, issue_date, subtotal, vat, total from invoices",
    );
    expect(invoice).toEqual({
      payment_id: paymentId,
      resident_id: R1,
      lot_id: L1,
      dian_status: "draft",
      issue_date: null,
      subtotal: lines.reduce((a, l) => a + l.base, 0),
      vat: lines.reduce((a, l) => a + l.vat, 0),
      total: 400_000,
    });
    expect(await rows("select status, invoice_id, attempts from invoice_requests")).toEqual([
      { status: "done", invoice_id: result.invoiceId, attempts: 1 },
    ]);
    // Diciembre no se pagó: no se factura.
    expect(await count("invoice_lines", "concept = 'ordinary_fee' and description like '%diciembre%'")).toBe(0);

    const audits = await rows<{ action: string; actor_type: string }>(
      "select action, actor_type from audit_log where action in ('invoice.drafted', 'resident.document_decrypted')",
    );
    expect(audits.map((a) => [a.action, a.actor_type]).sort()).toEqual([
      ["invoice.drafted", "system"],
      ["resident.document_decrypted", "system"],
    ]);
    expect(await count("audit_log", `concat_ws('|', \`before\`, \`after\`) like '%${LAURA_DOCUMENT}%'`)).toBe(0);
  });

  it("pago con excedente: una línea de anticipo por el saldo a favor; sin mora, sin líneas de intereses", async () => {
    await withRange();
    const { partial, total } = await overpayment();
    await process(partial);
    const second = await process(total);

    expect((await linesOf(second.invoiceId)).map((l) => [l.concept, l.fee_id, l.description, l.total])).toEqual([
      ["ordinary_fee", expect.any(String), "Cuota ordinaria · periodo de origen: noviembre de 2026", FEE - (400_000 - 30_220 - FEE)],
      ["ordinary_fee", expect.any(String), "Cuota ordinaria · periodo de origen: diciembre de 2026", FEE],
      ["advance_payment", null, ADVANCE_LINE_DESCRIPTION, 400_000],
    ]);
    expect(await rows("select amount from lot_credits where payment_id = ?", [total])).toEqual([{ amount: 400_000 }]);
    expect(await rows("select total from invoices where id = ?", [second.invoiceId])).toEqual([{ total: TOTAL }]);
    expect(await count("invoice_lines", `invoice_id = '${second.invoiceId}' and concept = 'late_interest'`)).toBe(0);
  });

  it("aplicar después el saldo a favor a una cuota no genera factura ni se puede facturar", async () => {
    await withRange();
    const { partial, total } = await overpayment();
    await process(partial);
    await process(total);
    // Enero, generada el 20/12; la administración aplica el saldo a favor el 22/12.
    await sql.exec(`insert into fees (id, project_id, lot_id, period, kind, amount, assembly_reference, created_by, created_at) values
      ('${ENE}', '${P1}', '${L1}', '2027-01-01', 'ordinary', ${FEE}, 'Acta 12', '${ADMIN}', '2026-12-20 12:00:00')`);
    const [credit] = await rows<{ id: string }>("select id from lot_credits");
    const D22 = new Date("2026-12-22T15:00:00.000Z");
    const preview = await previewCreditApplication(
      db,
      staff,
      creditApplicationPreviewSchema.parse({ lotId: L1, creditId: credit?.id, amount: "348.000" }),
      D22,
    );
    await applyLotCredit(
      db,
      staff,
      creditApplicationSchema.parse({
        lotId: L1,
        creditId: preview.creditId,
        amount: "348.000",
        expected: preview.lines.map((l) => ({ feeId: l.feeId, interest: l.interest, capital: l.capital })),
      }),
      D22,
    );
    expect(await count("lot_credit_applications", `fee_id = '${ENE}'`)).toBe(1);

    // Ni solicitud ni factura nuevas: ya se facturó como anticipo.
    expect(await count("invoice_requests")).toBe(2);
    expect(await count("invoices")).toBe(2);
    expect(await processPendingInvoiceRequests(db, P1, options)).toEqual({ processed: 0, failed: 0 });
    expect(await count("invoice_lines", `fee_id = '${ENE}'`)).toBe(0);
    // Y la base impide facturarla: una línea solo puede ser de una imputación de su pago.
    const [invoice] = await rows<{ id: string }>("select id from invoices where payment_id = ?", [total]);
    await expect(
      sql.query(
        `insert into invoice_lines (id, project_id, invoice_id, payment_id, line_number, concept, fee_id, description, base, vat_rate_pct, vat, total)
         values (uuid(), ?, ?, ?, 9, 'ordinary_fee', ?, 'Cuota ordinaria', 292437, 19.00, 55563, 348000)`,
        [P1, invoice?.id, total, ENE],
      ),
    ).rejects.toThrow(/invoice_lines_allocation_fk/);
    // Ni un segundo anticipo del mismo pago.
    await expect(
      sql.query(
        `insert into invoice_lines (id, project_id, invoice_id, payment_id, line_number, concept, fee_id, description, base, vat_rate_pct, vat, total)
         values (uuid(), ?, ?, ?, 9, 'advance_payment', null, 'Anticipo', 84034, 19.00, 15966, 100000)`,
        [P1, invoice?.id, total],
      ),
    ).rejects.toThrow(/invoice_lines_advance_unique/);
  });

  it.skipIf(!hasXmllint)("el XML de una factura por pago (con anticipo) valida contra los XSD", async () => {
    await withRange();
    const { partial, total } = await overpayment();
    await process(partial);
    const { invoiceId } = await process(total);
    await fixIssue(sql, invoiceId, new Date("2026-12-19T13:00:00.000Z"));
    const { xml } = await buildInvoiceXml(db, { projectId: P1 }, invoiceId, {
      config: loadDianConfig(TEST_DIAN_ENV),
      issuer: TEST_ISSUER,
      piiKeyring: TEST_PII_KEYRING,
    });
    expect(xml).toMatch(/<cbc:ID schemeID="999"[^>]*>KP-ANTICIPO<\/cbc:ID>/);
    expect(xml).toContain(`<cbc:Description>${ADVANCE_LINE_DESCRIPTION}</cbc:Description>`);
    validateAgainstXsd(xml);
  });
});

describe("processInvoiceRequest: fallos y reproceso", () => {
  it("sin resolución vigente: el pago queda registrado, la solicitud pendiente con el error y una sola alerta", async () => {
    const paymentId = await partialPayment();
    for (let attempt = 0; attempt < 2; attempt++) {
      const error = await process(paymentId).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(InvoicingError);
      expect((error as InvoicingError).code).toBe("range_missing");
    }
    expect(await count("payments")).toBe(1);
    expect(await count("receipts")).toBe(1);
    expect(await count("payment_allocations", `payment_id = '${paymentId}'`)).toBe(3);
    expect(await count("invoices")).toBe(0);
    expect(await count("audit_log", "action in ('invoice.drafted', 'resident.document_decrypted')")).toBe(0);
    expect(await rows("select status, invoice_id, attempts, last_error from invoice_requests")).toEqual([
      { status: "pending", invoice_id: null, attempts: 2, last_error: "No hay una resolución de facturación vigente para 2026-12-18." },
    ]);
    expect(await rows("select kind, lot_id, payment_id, reason from payment_alerts where kind = 'invoice_failed'")).toEqual([
      {
        kind: "invoice_failed",
        lot_id: L1,
        payment_id: paymentId,
        reason: "Factura del pago: No hay una resolución de facturación vigente para 2026-12-18.",
      },
    ]);

    // Con la resolución, el reproceso crea la factura una sola vez.
    await withRange();
    expect(await processPendingInvoiceRequests(db, P1, options)).toEqual({ processed: 1, failed: 0 });
    expect(await processPendingInvoiceRequests(db, P1, options)).toEqual({ processed: 0, failed: 0 });
    const again = await process(paymentId);
    expect(again.created).toBe(false);
    expect(await count("invoices")).toBe(1);
    expect(await rows("select status, attempts from invoice_requests")).toEqual([{ status: "done", attempts: 3 }]);
    expect(await rows("select next_number from invoice_numbering_ranges")).toEqual([{ next_number: 990_000_001 }]);
  });

  it("sin la cédula del residente no se crea la factura; con ella, sí", async () => {
    await withRange();
    const paymentId = await partialPayment();
    await sql.query("update residents set document_encrypted = null where id = ?", [R1]);
    const error = await process(paymentId).catch((e: unknown) => e);
    expect((error as InvoicingError).code).toBe("customer_document_missing");
    expect(await count("invoices")).toBe(0);
    // El consecutivo no se consumió: sin huecos.
    expect(await rows("select next_number from invoice_numbering_ranges")).toEqual([{ next_number: 990_000_000 }]);
    expect(await count("payment_alerts", "kind = 'invoice_failed'")).toBe(1);

    await storeResidentDocument(sql);
    expect((await process(paymentId)).number).toBe(990_000_000);
  });

  it("sin datos fiscales del emisor no se factura (y el pago sigue registrado)", async () => {
    await withRange();
    const paymentId = await partialPayment();
    const error = await process(paymentId, { issuer: { ...TEST_ISSUER, nit: "" } }).catch((e: unknown) => e);
    expect((error as InvoicingError).code).toBe("issuer_incomplete");
    expect(await count("payments")).toBe(1);
    expect(await rows("select status, attempts from invoice_requests")).toEqual([{ status: "pending", attempts: 1 }]);
  });

  it("dos procesos simultáneos sobre la misma solicitud generan una sola factura", async () => {
    await withRange();
    const paymentId = await partialPayment();
    const requestId = await invoiceRequestIdOf(sql, paymentId);

    const lock = await sql.hold(`select id from invoice_requests where id = '${requestId}' for update`);
    // Los dos se tratan igual: gane quien gane, el resultado es el mismo.
    const running = Promise.all([0, 1].map(() => processInvoiceRequest(db, requestId, options).catch((e: unknown) => e)));
    try {
      await lock.waitForWaiters(2);
    } finally {
      await lock.release();
    }
    const results = await running;

    for (const r of results) expect(r).not.toBeInstanceOf(Error);
    const done = results as Awaited<ReturnType<typeof processInvoiceRequest>>[];
    expect(done.map((r) => r.created).sort()).toEqual([false, true]);
    expect(new Set(done.map((r) => r.invoiceId)).size).toBe(1);
    expect(await count("invoices")).toBe(1);
    expect(await count("invoice_lines")).toBe(5);
    expect(await rows("select next_number from invoice_numbering_ranges")).toEqual([{ next_number: 990_000_001 }]);
    expect(await count("payment_alerts", "kind = 'invoice_failed'")).toBe(0);
  });

  it("la base no admite dos facturas del mismo pago", async () => {
    await withRange();
    const paymentId = await partialPayment();
    const { invoiceId } = await process(paymentId);
    await expect(
      sql.query(
        `insert into invoices (id, project_id, lot_id, payment_id, resident_id, numbering_range_id, prefix, number, subtotal, vat, total)
         select uuid(), project_id, lot_id, payment_id, resident_id, numbering_range_id, prefix, number + 1, subtotal, vat, total
         from invoices where id = ?`,
        [invoiceId],
      ),
    ).rejects.toThrow(/invoices_payment_unique/);
    await expect(sql.query("update invoice_requests set status = 'pending'")).rejects.toThrow(/invoice_requests/);
    await expect(sql.query("delete from invoice_requests")).rejects.toThrow(/invoice_requests/);
  });
});
