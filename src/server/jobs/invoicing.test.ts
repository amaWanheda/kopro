import { NonRetriableError } from "inngest";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { type MockDian, type MockHandler, mockReplies, startMockDian } from "@/test/dian-mock";
import {
  insertRange,
  insertVatRate,
  LAURA_DOCUMENT,
  paymentIdOf,
  payWithLateInterest,
  storeResidentDocument,
  TEST_DIAN_ENV,
  TEST_ISSUER,
  TEST_PII_KEYRING,
  testSigningCertificate,
  type TestCertificate,
} from "@/test/invoicing-fixture";
import { sharedTestDb, type TestSql } from "@/test/mariadb";
import { P1, seedPaymentsFixture } from "@/test/payments-fixture";

import type { Db } from "../auth/types";
import { type DianConfig, loadDianConfig } from "../invoicing/dian-env";
import { DianServiceError, InvoicingError } from "../invoicing/errors";
import { validateStartupEnv } from "../startup-env";

import { notifyPaymentApproved } from "./inngest";
import {
  invoicePayment,
  type InvoicingJobDeps,
  issueCreditNotes,
  invoicingJobDeps,
  type InvoicingJobOptions,
  type JobStep,
  STATUS_CHECK_DELAYS,
  sweepInvoices,
} from "./invoicing";

/**
 * La facturación automática (Fase 2c), sin Inngest: un `step` simulado que, como
 * Inngest, guarda el resultado de cada paso terminado y lo reutiliza al
 * reejecutar la función. Las llamadas a la DIAN van a un servidor SIMULADO en
 * localhost, con un certificado de prueba (nunca la DIAN ni el certificado reales).
 */

type FakeStep = JobStep & { log: string[]; executed: string[] };

/** `executed`: pasos que corrieron de verdad; `log`: también los reutilizados y las esperas. */
function fakeStep(): FakeStep {
  const memo = new Map<string, unknown>();
  const log: string[] = [];
  const executed: string[] = [];
  return {
    log,
    executed,
    async run<T>(id: string, fn: () => Promise<T>): Promise<T> {
      log.push(id);
      if (memo.has(id)) return memo.get(id) as T;
      executed.push(id);
      const value = await fn();
      memo.set(id, value);
      return value;
    },
    async sleep(id: string) {
      log.push(id);
    },
  };
}

const PAYMENT = { projectId: P1, paymentId: "50000000-0000-4000-8000-000000000001" };
const INVOICE = { projectId: P1, invoiceId: "60000000-0000-4000-8000-0000000000aa" };
const CREDIT_NOTE = { projectId: P1, creditNoteId: "70000000-0000-4000-8000-0000000000aa" };

function simulatedDeps(over: Partial<InvoicingJobDeps> = {}): InvoicingJobDeps & { calls: string[] } {
  const calls: string[] = [];
  const track = <A extends unknown[], R>(name: string, fn: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      calls.push(name);
      return fn(...args);
    };
  return {
    calls,
    isConfigured: () => true,
    createInvoice: track("createInvoice", over.createInvoice ?? (async () => INVOICE)),
    processRequest: track("processRequest", over.processRequest ?? (async () => INVOICE)),
    sign: track("sign", over.sign ?? (async () => undefined)),
    send: track("send", over.send ?? (async () => "sent" as const)),
    check: track("check", over.check ?? (async () => "accepted" as const)),
    listPendingRequests: over.listPendingRequests ?? (async () => []),
    listUnsentInvoices: over.listUnsentInvoices ?? (async () => []),
    listSentInvoices: over.listSentInvoices ?? (async () => []),
    releaseWaitingCreditNotes: over.releaseWaitingCreditNotes ?? (async () => 0),
    processCreditNoteRequest: track(
      "processCreditNoteRequest",
      over.processCreditNoteRequest ?? (async () => ({ status: "done" as const, creditNoteIds: [CREDIT_NOTE.creditNoteId] })),
    ),
    signCreditNote: track("signCreditNote", over.signCreditNote ?? (async () => undefined)),
    sendCreditNote: track("sendCreditNote", over.sendCreditNote ?? (async () => "sent" as const)),
    checkCreditNote: track("checkCreditNote", over.checkCreditNote ?? (async () => "accepted" as const)),
    listPendingCreditNoteRequests: over.listPendingCreditNoteRequests ?? (async () => []),
    listUnsentCreditNotes: over.listUnsentCreditNotes ?? (async () => []),
    listSentCreditNotes: over.listSentCreditNotes ?? (async () => []),
    alertStaleDocuments: over.alertStaleDocuments ?? (async () => 0),
    attachDocument: track("attachDocument", over.attachDocument ?? (async () => undefined)),
    deliverDocument: track("deliverDocument", over.deliverDocument ?? (async () => "delivered" as const)),
    listUndeliveredDocuments: over.listUndeliveredDocuments ?? (async () => []),
    ...(over.isConfigured ? { isConfigured: over.isConfigured } : {}),
  };
}

describe("invoicePayment con dependencias simuladas", () => {
  it("ejecuta los pasos en orden: factura, firma, envío, espera y consulta hasta la respuesta final", async () => {
    let checks = 0;
    const deps = simulatedDeps({ check: async () => (++checks < 2 ? "sent" : "accepted") });
    const step = fakeStep();
    expect(await invoicePayment(PAYMENT, step, deps)).toEqual({ status: "accepted", invoiceId: INVOICE.invoiceId });
    expect(step.log).toEqual([
      "process-invoice-request",
      "sign-invoice",
      "send-invoice",
      "wait-dian-1",
      "check-invoice-status-1",
      "wait-dian-2",
      "check-invoice-status-2",
      "attach-document",
      "deliver-document",
      "release-credit-notes",
    ]);
    expect(deps.calls).toEqual(["createInvoice", "sign", "send", "check", "check", "attachDocument", "deliverDocument"]);
  });

  it("sin respuesta final tras todas las consultas, termina en sent y la deja para el barrido", async () => {
    const deps = simulatedDeps({ check: async () => "sent" });
    expect(await invoicePayment(PAYMENT, fakeStep(), deps)).toMatchObject({ status: "sent" });
    expect(deps.calls.filter((c) => c === "check")).toHaveLength(STATUS_CHECK_DELAYS.length);
  });

  it("un error reintentable se relanza como reintentable y, al reintentar, no repite los pasos ya hechos", async () => {
    let fail = true;
    const deps = simulatedDeps({
      send: async () => {
        if (fail) throw new DianServiceError("dian_unavailable", "La DIAN no respondió a tiempo (SendTestSetAsync).", true);
        return "accepted";
      },
    });
    const step = fakeStep();
    const error = await invoicePayment(PAYMENT, step, deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(NonRetriableError);
    expect((error as Error).message).toBe("La DIAN no respondió a tiempo (SendTestSetAsync).");

    fail = false;
    expect(await invoicePayment(PAYMENT, step, deps)).toMatchObject({ status: "accepted" });
    expect(deps.calls).toEqual(["createInvoice", "sign", "send", "send", "attachDocument", "deliverDocument"]);
  });

  it("un fallo inesperado (p. ej. de la base) es reintentable y no expone su detalle", async () => {
    const deps = simulatedDeps({ sign: async () => Promise.reject(new Error("Failed query: select ... params: 1020304050")) });
    const error = await invoicePayment(PAYMENT, fakeStep(), deps).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(NonRetriableError);
    expect((error as Error).message).toBe("Fallo transitorio: Error");
  });

  it("un error definitivo usa NonRetriableError y no sigue con los demás pasos", async () => {
    const deps = simulatedDeps({
      createInvoice: async () => Promise.reject(new InvoicingError("customer_document_missing", "El residente no tiene la cédula guardada.")),
    });
    const error = await invoicePayment(PAYMENT, fakeStep(), deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NonRetriableError);
    expect((error as Error).message).toBe("El residente no tiene la cédula guardada.");
    expect(deps.calls).toEqual(["createInvoice"]);
  });

  it("un rechazo de la DIAN termina la ejecución con NonRetriableError", async () => {
    const deps = simulatedDeps({ send: async () => "rejected" });
    await expect(invoicePayment(PAYMENT, fakeStep(), deps)).rejects.toBeInstanceOf(NonRetriableError);
  });

  it("sin facturación configurada no ejecuta ningún paso", async () => {
    const deps = simulatedDeps({ isConfigured: () => false });
    const step = fakeStep();
    expect(await invoicePayment(PAYMENT, step, deps)).toEqual({ status: "not_configured" });
    expect(await sweepInvoices(step, deps)).toEqual({ status: "not_configured" });
    expect(step.log).toEqual([]);
    expect(deps.calls).toEqual([]);
  });

  it("el barrido sigue con los demás aunque uno falle", async () => {
    const other = { projectId: P1, invoiceId: "60000000-0000-4000-8000-0000000000bb" };
    const deps = simulatedDeps({
      listUnsentInvoices: async () => [INVOICE, other],
      sign: async (invoice) => {
        if (invoice.invoiceId === INVOICE.invoiceId) throw new InvoicingError("certificate_invalid", "El certificado no está vigente.");
      },
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await sweepInvoices(fakeStep(), deps)).toEqual({ status: "done", requests: 0, sent: 1, checked: 0, delivered: 0, stale: 0, failed: 1 });
    vi.restoreAllMocks();
  });
});

// ---------------------------------------------------------------------------
// Con la base y el servicio DIAN simulado

const shared = sharedTestDb();
let sql: TestSql;
let db: Db;
const rows = async <T = Record<string, unknown>>(statement: string, params: unknown[] = []) =>
  (await sql.query<T>(statement, params)).rows;

const TEST_SET_ID = "0d2e2883-eb8d-4f2c-a8b3-4b2a9a1d0e11";
const ZIP_KEY = "8a1f2b3c-0000-4000-8000-00000000abcd";
/** 19/12/2026, 8:00 en Colombia: el día después del pago. */
const JOB_AT = new Date("2026-12-19T13:00:00.000Z");

let cert: TestCertificate;
let habilitacion: DianConfig;
let mock: MockDian | null = null;
let handler: MockHandler;
let output: string[];

beforeAll(() => {
  cert = testSigningCertificate();
  habilitacion = loadDianConfig({
    ...TEST_DIAN_ENV,
    DIAN_CERT_P12_BASE64: cert.p12Base64,
    DIAN_CERT_PASSWORD: cert.password,
    DIAN_TEST_SET_ID: TEST_SET_ID,
    DIAN_HABILITACION_METHOD: "set",
  });
});

beforeEach(async () => {
  const test = await shared.fresh();
  sql = test.sql;
  db = test.db;
  await seedPaymentsFixture(sql);
  await insertVatRate(sql);
  await insertRange(sql, { prefix: "SETP", from: 990_000_000, to: 995_000_000, validFrom: "2019-01-19", validTo: "2030-01-19" });
  handler = () => mockReplies.fault("Sin respuesta configurada");
  mock = await startMockDian((request) => handler(request));
  output = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      output.push(args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack}` : String(a))).join(" "));
    });
  }
});

afterEach(async () => {
  vi.restoreAllMocks();
  await mock?.close();
  mock = null;
});

const jobDeps = (extra: Partial<InvoicingJobOptions> = {}) =>
  invoicingJobDeps(db, {
    config: habilitacion,
    issuer: TEST_ISSUER,
    piiKeyring: TEST_PII_KEYRING,
    endpoint: mock?.url,
    timeoutMs: 2_000,
    now: () => JOB_AT,
    // Sin proveedor de entrega: las entregas quedan pendientes y no se escribe nada en disco.
    delivery: null,
    ...extra,
  });

const accepting: MockHandler = (request) =>
  request.operation === "SendTestSetAsync"
    ? mockReplies.uploaded(ZIP_KEY)
    : mockReplies.statusZip([{ isValid: true, statusCode: "00", description: "Procesado Correctamente." }]);

const invoiceStatuses = async () => (await rows<{ dian_status: string }>("select dian_status from invoices")).map((r) => r.dian_status);
const requestState = async () =>
  rows<{ status: string; attempts: number; last_error: string | null }>("select status, attempts, last_error from invoice_requests");
const invoiceAlerts = () => rows<{ reason: string }>("select reason from payment_alerts where kind = 'invoice_failed'");

function expectNoSecretsInOutput(): void {
  const all = output.join("\n");
  for (const secret of [LAURA_DOCUMENT, cert.password, cert.p12Base64.slice(0, 40), TEST_DIAN_ENV.DIAN_TEST_TECHNICAL_KEY]) {
    expect(all).not.toContain(secret);
  }
}

describe("issueCreditNotes con dependencias simuladas", () => {
  const REQUEST = { projectId: P1, requestId: "80000000-0000-4000-8000-0000000000aa" };
  const id = CREDIT_NOTE.creditNoteId;

  it("crea la nota, la firma, la envía y consulta mientras siga en sent", async () => {
    let checks = 0;
    const deps = simulatedDeps({ checkCreditNote: async () => (++checks < 2 ? "sent" : "accepted") });
    const step = fakeStep();
    expect(await issueCreditNotes(REQUEST, step, deps)).toEqual({ status: "done", creditNotes: [{ creditNoteId: id, status: "accepted" }] });
    expect(step.log).toEqual([
      "process-credit-note-request",
      `sign-credit-note-${id}`,
      `send-credit-note-${id}`,
      `wait-dian-${id}-1`,
      `check-credit-note-${id}-1`,
      `wait-dian-${id}-2`,
      `check-credit-note-${id}-2`,
      `attach-credit-note-${id}`,
      `deliver-credit-note-${id}`,
    ]);
    expect(deps.calls).toEqual([
      "processCreditNoteRequest",
      "signCreditNote",
      "sendCreditNote",
      "checkCreditNote",
      "checkCreditNote",
      "attachDocument",
      "deliverDocument",
    ]);
  });

  it("si la factura aún no está aceptada, espera sin firmar ni enviar nada", async () => {
    const deps = simulatedDeps({ processCreditNoteRequest: async () => ({ status: "waiting", creditNoteIds: [] }) });
    expect(await issueCreditNotes(REQUEST, fakeStep(), deps)).toEqual({ status: "waiting" });
    expect(deps.calls).toEqual(["processCreditNoteRequest"]);
  });

  it("un rechazo de la DIAN no se reintenta", async () => {
    const deps = simulatedDeps({ sendCreditNote: async () => "rejected" });
    await expect(issueCreditNotes(REQUEST, fakeStep(), deps)).rejects.toBeInstanceOf(NonRetriableError);
  });

  it("sin facturación configurada no hace nada", async () => {
    const deps = simulatedDeps({ isConfigured: () => false });
    expect(await issueCreditNotes(REQUEST, fakeStep(), deps)).toEqual({ status: "not_configured" });
    expect(deps.calls).toEqual([]);
  });
});

describe("invoicePayment con la base", () => {
  it("factura, firma, envía y consulta el pago hasta que la DIAN lo acepta, todo como el sistema", async () => {
    await storeResidentDocument(sql);
    await payWithLateInterest(db);
    const paymentId = await paymentIdOf(sql, "KP-1");
    handler = accepting;

    expect(await invoicePayment({ projectId: P1, paymentId }, fakeStep(), jobDeps())).toMatchObject({ status: "accepted" });
    expect(await invoiceStatuses()).toEqual(["accepted"]);
    expect(await requestState()).toEqual([{ status: "done", attempts: 1, last_error: null }]);
    const audits = await rows<{ action: string; actor_type: string }>(
      "select action, actor_type from audit_log where action like 'invoice.%' order by id",
    );
    expect(audits.map((a) => a.action).sort()).toEqual([
      "invoice.accepted",
      "invoice.attached_document_created",
      "invoice.drafted",
      "invoice.sent",
      "invoice.signed",
    ]);
    expect(new Set(audits.map((a) => a.actor_type))).toEqual(new Set(["system"]));
    expect(await invoiceAlerts()).toEqual([]);
    expectNoSecretsInOutput();
  });

  it("un error reintentable de la DIAN no deja estado a medias: firmada, sin envíos ni alertas; el reintento la envía una sola vez", async () => {
    await storeResidentDocument(sql);
    await payWithLateInterest(db);
    const paymentId = await paymentIdOf(sql, "KP-1");
    handler = () => ({ status: 503, body: "Service Unavailable" });
    const step = fakeStep();

    const error = await invoicePayment({ projectId: P1, paymentId }, step, jobDeps()).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(NonRetriableError);
    expect(await invoiceStatuses()).toEqual(["signed"]);
    expect(await rows("select id from dian_submissions")).toEqual([]);
    expect(await invoiceAlerts()).toEqual([]);

    handler = accepting;
    expect(await invoicePayment({ projectId: P1, paymentId }, step, jobDeps())).toMatchObject({ status: "accepted" });
    expect(await rows("select id from invoices")).toHaveLength(1);
    expect(await rows("select operation from dian_submissions where operation = 'SendTestSetAsync'")).toHaveLength(1);
  });

  it("un error definitivo (falta la cédula) no reintenta y abre una sola alerta aunque se repita", async () => {
    await payWithLateInterest(db);
    const paymentId = await paymentIdOf(sql, "KP-1");

    for (let run = 0; run < 2; run++) {
      const error = await invoicePayment({ projectId: P1, paymentId }, fakeStep(), jobDeps()).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(NonRetriableError);
    }
    expect(await invoiceStatuses()).toEqual([]);
    expect(await requestState()).toEqual([expect.objectContaining({ status: "pending", attempts: 2 })]);
    expect(await invoiceAlerts()).toHaveLength(1);
    expect(mock?.requests).toEqual([]);
    expectNoSecretsInOutput();
  });
});

describe("barrido de la facturación", () => {
  it("recoge el pago cuyo evento nunca se envió: lo factura, firma, envía y consulta", async () => {
    await storeResidentDocument(sql);
    // El webhook registra el pago sin aviso (como si el envío del evento hubiera fallado).
    await payWithLateInterest(db);
    handler = (request) =>
      request.operation === "SendTestSetAsync" ? mockReplies.uploaded(ZIP_KEY) : mockReplies.statusZip([]);

    const first = await sweepInvoices(fakeStep(), jobDeps());
    expect(first).toEqual({ status: "done", requests: 1, sent: 1, checked: 1, delivered: 0, stale: 0, failed: 0 });
    expect(await requestState()).toEqual([expect.objectContaining({ status: "done" })]);
    // La DIAN aún no la procesó: sigue en sent para el próximo barrido.
    expect(await invoiceStatuses()).toEqual(["sent"]);

    handler = accepting;
    // Aceptada en este barrido: en el mismo barrido se generan su AttachedDocument y su entrega.
    expect(await sweepInvoices(fakeStep(), jobDeps())).toEqual({ status: "done", requests: 0, sent: 0, checked: 1, delivered: 1, stale: 0, failed: 0 });
    expect(await invoiceStatuses()).toEqual(["accepted"]);
    expect(await rows("select status from document_deliveries")).toEqual([{ status: "pending_delivery" }]);
    expect(await rows("select id from invoices")).toHaveLength(1);
    expect(await invoiceAlerts()).toEqual([]);
  });
});

describe("sin DIAN_* ni INNGEST_*", () => {
  it("la app arranca, el pago se registra y la solicitud queda pendiente sin intentos ni alerta invoice_failed", async () => {
    const env = { NODE_ENV: "production", PII_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64") };
    expect(() => validateStartupEnv(env)).not.toThrow();

    // El aviso del webhook no envía nada (automatización desactivada) y no falla.
    await payWithLateInterest(db);
    const paymentId = await paymentIdOf(sql, "KP-1");
    await notifyPaymentApproved({ projectId: P1, paymentId });

    const deps = invoicingJobDeps(db, { env, issuer: TEST_ISSUER, piiKeyring: TEST_PII_KEYRING });
    expect(await invoicePayment({ projectId: P1, paymentId }, fakeStep(), deps)).toEqual({ status: "not_configured" });
    expect(await sweepInvoices(fakeStep(), deps)).toEqual({ status: "not_configured" });

    expect(await rows("select id from payments")).toHaveLength(1);
    expect(await requestState()).toEqual([{ status: "pending", attempts: 0, last_error: null }]);
    expect(await invoiceAlerts()).toEqual([]);
    expect(mock?.requests).toEqual([]);
  });
});
