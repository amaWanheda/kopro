import "server-only";

import { and, asc, eq, inArray, lt, sql } from "drizzle-orm";
import { NonRetriableError } from "inngest";

import {
  creditNoteDocuments,
  creditNoteRequests,
  creditNotes,
  type DIAN_STATUSES,
  documentDeliveries,
  invoiceDocuments,
  invoiceRequests,
  invoices,
  paymentAlerts,
} from "@/db/schema";

import type { Db } from "../auth/types";
import type { PiiKeyring } from "../crypto/pii";
import { safeErrorDetail, UserError } from "../errors";
import { systemInvoicingActor } from "../invoicing/actor";
import { type DianConfig, isDianConfigured } from "../invoicing/dian-env";
import { DianServiceError } from "../invoicing/errors";
import { alertStaleDocument } from "../invoicing/alerts";
import { pendingCreditNoteRequestsOfLot, processCreditNoteRequest } from "../invoicing/credit-notes";
import { defaultInvoiceDelivery, type InvoiceDelivery } from "../invoicing/delivery";
import { type DeliveryOutcome, deliverDocument, ensureAttachedDocument, prepareDelivery } from "../invoicing/documents";
import { processInvoiceRequest } from "../invoicing/requests";
import { signCreditNote, signInvoice } from "../invoicing/signing";
import { checkCreditNoteStatus, checkInvoiceStatus, sendCreditNote, sendInvoice } from "../invoicing/submission";

import { type CreditNoteRequestedData, notifyCreditNoteRequested, type PaymentApprovedData } from "./inngest";

/**
 * Facturación automática de cada pago (Fase 2c). La lógica no depende de
 * Inngest: recibe los pasos (`JobStep`) y las dependencias, así se prueba con
 * dependencias simuladas. Las funciones de Inngest están en `functions.ts`.
 *
 * Cada paso es idempotente (solicitud bloqueada, factura bloqueada, bloqueo con
 * nombre en el envío): reejecutarlo no duplica facturas, firmas ni envíos.
 * Los errores que salen de un paso nunca llevan cédulas, XML ni secretos.
 */

export type DianStatus = (typeof DIAN_STATUSES)[number];

/** Lo que la lógica usa de `step` de Inngest. */
export type JobStep = {
  run<T>(id: string, fn: () => Promise<T>): Promise<T>;
  sleep(id: string, duration: string): Promise<void>;
};

export type InvoiceRef = { projectId: string; invoiceId: string };
export type RequestRef = { projectId: string; requestId: string };
export type CreditNoteRef = { projectId: string; creditNoteId: string };
/** Factura o nota crédito aceptada, para su AttachedDocument y su entrega. */
export type DocumentJobRef = { projectId: string; kind: "invoice" | "credit_note"; id: string };
export type CreditNoteRequestOutcome =
  | { status: "done"; creditNoteIds: string[] }
  | { status: "waiting" | "not_needed"; creditNoteIds: [] };

export type InvoicingJobDeps = {
  /** false: facturación no configurada en este entorno; no se hace nada. */
  isConfigured(): boolean;
  /** Crea la factura del pago (o devuelve la ya creada). */
  createInvoice(payment: PaymentApprovedData): Promise<InvoiceRef>;
  processRequest(request: RequestRef): Promise<InvoiceRef>;
  sign(invoice: InvoiceRef): Promise<void>;
  send(invoice: InvoiceRef): Promise<DianStatus>;
  check(invoice: InvoiceRef): Promise<DianStatus>;
  listPendingRequests(limit: number): Promise<RequestRef[]>;
  /** Facturas en `draft` o `signed`. */
  listUnsentInvoices(limit: number): Promise<InvoiceRef[]>;
  /** Facturas en `sent`: la DIAN aún no da su respuesta final. */
  listSentInvoices(limit: number): Promise<InvoiceRef[]>;
  /** La DIAN aceptó la factura: vuelve a avisar de las solicitudes de nota crédito que esperaban en su lote. */
  releaseWaitingCreditNotes(invoice: InvoiceRef): Promise<number>;
  /** Crea la(s) nota(s) de la solicitud; espera si la factura aún no está aceptada. */
  processCreditNoteRequest(request: CreditNoteRequestedData): Promise<CreditNoteRequestOutcome>;
  signCreditNote(note: CreditNoteRef): Promise<void>;
  sendCreditNote(note: CreditNoteRef): Promise<DianStatus>;
  checkCreditNote(note: CreditNoteRef): Promise<DianStatus>;
  listPendingCreditNoteRequests(limit: number): Promise<CreditNoteRequestedData[]>;
  /** Notas en `draft` o `signed`. */
  listUnsentCreditNotes(limit: number): Promise<CreditNoteRef[]>;
  /** Notas en `sent`. */
  listSentCreditNotes(limit: number): Promise<CreditNoteRef[]>;
  /** Abre la alerta `dian_stale` de facturas y notas con más de 24 horas sin respuesta final (una por documento). */
  alertStaleDocuments(limit: number): Promise<number>;
  /** Documento aceptado: genera su AttachedDocument (una vez) y deja su entrega en `pending_delivery`. */
  attachDocument(document: DocumentJobRef): Promise<void>;
  /** Entrega el ZIP al adquiriente con el proveedor del entorno (sin proveedor, queda pendiente). */
  deliverDocument(document: DocumentJobRef): Promise<DeliveryOutcome>;
  /** Aceptados sin AttachedDocument o sin entrega, y entregas pendientes si hay proveedor. */
  listUndeliveredDocuments(limit: number): Promise<DocumentJobRef[]>;
};

/** Esperas antes de cada consulta del estado mientras la factura siga en `sent`. */
export const STATUS_CHECK_DELAYS = ["15s", "1m", "5m", "30m"] as const;
/** Máximo de solicitudes y de facturas de cada grupo por ejecución del barrido. */
export const SWEEP_BATCH = 25;

/**
 * Traduce el error de un paso para Inngest:
 * - La DIAN no respondió (red, tiempo de espera, 503) o un fallo inesperado de
 *   la base: error normal, que Inngest reintenta con su política.
 * - Cualquier error de facturación definitivo (rechazo, datos fiscales, cédula,
 *   certificado…): `NonRetriableError`. La alerta `invoice_failed` ya la abrió
 *   la función de facturación (una sola por factura y motivo).
 * El mensaje es el de facturación (sin datos personales) o solo el tipo de error.
 */
export function toJobError(error: unknown): Error {
  if (error instanceof DianServiceError && error.retryable) return new Error(error.message);
  if (error instanceof UserError) return new NonRetriableError(error.message);
  return new Error(`Fallo transitorio: ${safeErrorDetail(error)}`);
}

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw toJobError(error);
  }
}

export type InvoicePaymentResult =
  | { status: "not_configured" }
  | { status: DianStatus; invoiceId: string };

/**
 * Función por evento `invoicing/payment.approved`: crea la factura del pago, la
 * firma, la envía y consulta su estado varias veces, espaciadas, mientras siga
 * en `sent`. Si al final sigue sin respuesta, la consulta el barrido.
 */
export async function invoicePayment(
  payment: PaymentApprovedData,
  step: JobStep,
  deps: InvoicingJobDeps,
): Promise<InvoicePaymentResult> {
  return issueInvoice(() => deps.createInvoice(payment), step, deps);
}

/**
 * Función por evento `invoicing/invoice.requested`: lo mismo que
 * `invoicePayment` para una solicitud que no sale de un pago (la aplicación de
 * un saldo a favor de rebaja): crea la factura, la firma, la envía y consulta.
 */
export async function invoiceRequest(request: RequestRef, step: JobStep, deps: InvoicingJobDeps): Promise<InvoicePaymentResult> {
  return issueInvoice(() => deps.processRequest(request), step, deps);
}

async function issueInvoice(
  create: () => Promise<InvoiceRef>,
  step: JobStep,
  deps: InvoicingJobDeps,
): Promise<InvoicePaymentResult> {
  if (!deps.isConfigured()) return { status: "not_configured" };
  const invoice = await step.run("process-invoice-request", () => guarded(create));
  await step.run("sign-invoice", () => guarded(() => deps.sign(invoice)));
  let status = await step.run("send-invoice", () => guarded(() => deps.send(invoice)));
  for (const [index, delay] of STATUS_CHECK_DELAYS.entries()) {
    if (status !== "sent") break;
    await step.sleep(`wait-dian-${index + 1}`, delay);
    status = await step.run(`check-invoice-status-${index + 1}`, () => guarded(() => deps.check(invoice)));
  }
  // Rechazo de la DIAN: definitivo. La alerta ya quedó abierta; la ejecución termina fallida, sin reintentos.
  if (status === "rejected") throw new NonRetriableError("La DIAN rechazó la factura. Revisa la alerta de facturación.");
  if (status === "accepted") {
    // AttachedDocument y entrega al adquiriente (con reintentos de Inngest; los pasos son idempotentes).
    const document: DocumentJobRef = { projectId: invoice.projectId, kind: "invoice", id: invoice.invoiceId };
    await step.run("attach-document", () => guarded(() => deps.attachDocument(document)));
    await step.run("deliver-document", () => guarded(() => deps.deliverDocument(document)));
    // Las notas crédito que esperaban esta factura ya pueden emitirse.
    await step.run("release-credit-notes", () => guarded(() => deps.releaseWaitingCreditNotes(invoice)));
  }
  return { status, invoiceId: invoice.invoiceId };
}

export type IssueCreditNotesResult =
  | { status: "not_configured" | "waiting" | "not_needed" }
  | { status: "done"; creditNotes: { creditNoteId: string; status: DianStatus }[] };

/**
 * Función por evento `invoicing/credit-note.requested`: crea la(s) nota(s) de la
 * solicitud y, por cada una, la firma, la envía y consulta su estado mientras
 * siga en `sent`, como `invoicePayment`. Si la factura aún no está aceptada, la
 * solicitud espera: se vuelve a avisar cuando la DIAN la acepte, y el barrido
 * la reintenta cada hora.
 */
export async function issueCreditNotes(
  request: CreditNoteRequestedData,
  step: JobStep,
  deps: InvoicingJobDeps,
): Promise<IssueCreditNotesResult> {
  if (!deps.isConfigured()) return { status: "not_configured" };
  const processed = await step.run("process-credit-note-request", () => guarded(() => deps.processCreditNoteRequest(request)));
  if (processed.status !== "done") return { status: processed.status };
  const results: { creditNoteId: string; status: DianStatus }[] = [];
  for (const creditNoteId of processed.creditNoteIds) {
    const note = { projectId: request.projectId, creditNoteId };
    await step.run(`sign-credit-note-${creditNoteId}`, () => guarded(() => deps.signCreditNote(note)));
    let status = await step.run(`send-credit-note-${creditNoteId}`, () => guarded(() => deps.sendCreditNote(note)));
    for (const [index, delay] of STATUS_CHECK_DELAYS.entries()) {
      if (status !== "sent") break;
      await step.sleep(`wait-dian-${creditNoteId}-${index + 1}`, delay);
      status = await step.run(`check-credit-note-${creditNoteId}-${index + 1}`, () => guarded(() => deps.checkCreditNote(note)));
    }
    if (status === "accepted") {
      const document: DocumentJobRef = { projectId: request.projectId, kind: "credit_note", id: creditNoteId };
      await step.run(`attach-credit-note-${creditNoteId}`, () => guarded(() => deps.attachDocument(document)));
      await step.run(`deliver-credit-note-${creditNoteId}`, () => guarded(() => deps.deliverDocument(document)));
    }
    results.push({ creditNoteId, status });
  }
  if (results.some((r) => r.status === "rejected")) {
    throw new NonRetriableError("La DIAN rechazó una nota crédito. Revisa la alerta de facturación.");
  }
  return { status: "done", creditNotes: results };
}

/** En el barrido un fallo no detiene los demás: ya quedó registrado (y alertado si es definitivo). */
async function attempt(work: () => Promise<unknown>): Promise<boolean> {
  try {
    await work();
    return true;
  } catch (error) {
    const reintentable = error instanceof DianServiceError && error.retryable;
    console.warn(`[tareas] barrido: ${error instanceof UserError ? error.message : safeErrorDetail(error)}${reintentable ? " (se reintenta en el próximo barrido)" : ""}`);
    return false;
  }
}

export type SweepResult =
  | { status: "not_configured" }
  | { status: "done"; requests: number; sent: number; checked: number; delivered: number; stale: number; failed: number };

/**
 * Barrido de cada hora: procesa las solicitudes pendientes (p. ej. de un pago
 * cuyo evento nunca se envió), firma y envía las facturas en `draft` o
 * `signed` y consulta las que siguen en `sent`; lo mismo con las notas crédito.
 * Al final, alerta de los documentos con más de 24 horas sin respuesta final.
 * Un paso por elemento, con un límite de lote por ejecución.
 */
export async function sweepInvoices(step: JobStep, deps: InvoicingJobDeps, limit = SWEEP_BATCH): Promise<SweepResult> {
  if (!deps.isConfigured()) return { status: "not_configured" };
  const result = { status: "done" as const, requests: 0, sent: 0, checked: 0, delivered: 0, stale: 0, failed: 0 };
  const count = (ok: boolean, key: "requests" | "sent" | "checked" | "delivered") => {
    if (ok) result[key] += 1;
    else result.failed += 1;
  };

  const requests = await step.run("list-pending-requests", () => deps.listPendingRequests(limit));
  for (const request of requests) {
    count(await step.run(`process-request-${request.requestId}`, () => attempt(() => deps.processRequest(request))), "requests");
  }
  const unsent = await step.run("list-unsent-invoices", () => deps.listUnsentInvoices(limit));
  for (const invoice of unsent) {
    const ok = await step.run(`sign-and-send-${invoice.invoiceId}`, () =>
      attempt(async () => {
        await deps.sign(invoice);
        await deps.send(invoice);
      }),
    );
    count(ok, "sent");
  }
  const sent = await step.run("list-sent-invoices", () => deps.listSentInvoices(limit));
  for (const invoice of sent) {
    const ok = await step.run(`check-invoice-${invoice.invoiceId}`, () =>
      attempt(async () => {
        if ((await deps.check(invoice)) === "accepted") await deps.releaseWaitingCreditNotes(invoice);
      }),
    );
    count(ok, "checked");
  }

  // Notas crédito: solicitudes pendientes (las que esperan una factura siguen esperando), envíos y consultas.
  const creditRequests = await step.run("list-pending-credit-note-requests", () => deps.listPendingCreditNoteRequests(limit));
  for (const request of creditRequests) {
    count(
      await step.run(`process-credit-note-request-${request.requestId}`, () => attempt(() => deps.processCreditNoteRequest(request))),
      "requests",
    );
  }
  const unsentNotes = await step.run("list-unsent-credit-notes", () => deps.listUnsentCreditNotes(limit));
  for (const note of unsentNotes) {
    const ok = await step.run(`sign-and-send-credit-note-${note.creditNoteId}`, () =>
      attempt(async () => {
        await deps.signCreditNote(note);
        await deps.sendCreditNote(note);
      }),
    );
    count(ok, "sent");
  }
  const sentNotes = await step.run("list-sent-credit-notes", () => deps.listSentCreditNotes(limit));
  for (const note of sentNotes) {
    count(await step.run(`check-credit-note-${note.creditNoteId}`, () => attempt(() => deps.checkCreditNote(note))), "checked");
  }

  // Aceptados: AttachedDocument y entrega de los que se quedaron atrás.
  const undelivered = await step.run("list-undelivered-documents", () => deps.listUndeliveredDocuments(limit));
  for (const document of undelivered) {
    const ok = await step.run(`deliver-${document.kind}-${document.id}`, () =>
      attempt(async () => {
        await deps.attachDocument(document);
        await deps.deliverDocument(document);
      }),
    );
    count(ok, "delivered");
  }

  result.stale = await step.run("alert-stale-documents", () => deps.alertStaleDocuments(limit));
  return result;
}

/** Opciones para pruebas: por defecto, la configuración de las variables de entorno. */
export type InvoicingJobOptions = {
  env?: Record<string, string | undefined>;
  config?: DianConfig;
  issuer?: unknown;
  piiKeyring?: PiiKeyring;
  /** Solo pruebas: URL del servicio DIAN simulado. */
  endpoint?: string;
  timeoutMs?: number;
  now?: () => Date;
  /** Aviso de una solicitud de nota crédito; por defecto, el evento de Inngest. */
  notifyCreditNote?: (data: CreditNoteRequestedData, eventId: string) => Promise<void>;
  /** Proveedor de entrega; por defecto, el del entorno (`defaultInvoiceDelivery`). `null`: ninguno. */
  delivery?: InvoiceDelivery | null;
};

/** Más de 24 horas sin respuesta final de la DIAN: alerta `dian_stale`. */
export const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

/** Dependencias reales: la base y las funciones de facturación, actuando como el sistema. */
export function invoicingJobDeps(db: Db, options: InvoicingJobOptions = {}): InvoicingJobDeps {
  const now = () => options.now?.() ?? new Date();
  const dian = () => ({ config: options.config, issuer: options.issuer, endpoint: options.endpoint, timeoutMs: options.timeoutMs, now: now() });
  const toRef = (created: { invoiceId: string }, projectId: string): InvoiceRef => ({ projectId, invoiceId: created.invoiceId });
  const delivery = () => (options.delivery === undefined ? defaultInvoiceDelivery(options.env) : options.delivery);

  return {
    isConfigured: () => (options.config ? true : isDianConfigured(options.env)),
    async createInvoice({ projectId, paymentId }) {
      const [request] = await db
        .select({ id: invoiceRequests.id })
        .from(invoiceRequests)
        .where(and(eq(invoiceRequests.projectId, projectId), eq(invoiceRequests.paymentId, paymentId)));
      if (!request) throw new UserError("El pago no tiene solicitud de factura en su proyecto.");
      return toRef(await processInvoiceRequest(db, request.id, { issuer: options.issuer, piiKeyring: options.piiKeyring, now: now() }), projectId);
    },
    async processRequest({ projectId, requestId }) {
      return toRef(await processInvoiceRequest(db, requestId, { issuer: options.issuer, piiKeyring: options.piiKeyring, now: now() }), projectId);
    },
    async sign({ projectId, invoiceId }) {
      await signInvoice(db, systemInvoicingActor(projectId), invoiceId, {
        config: options.config,
        issuer: options.issuer,
        piiKeyring: options.piiKeyring,
        now: now(),
      });
    },
    async send({ projectId, invoiceId }) {
      return (await sendInvoice(db, systemInvoicingActor(projectId), invoiceId, dian())).status;
    },
    async check({ projectId, invoiceId }) {
      return (await checkInvoiceStatus(db, systemInvoicingActor(projectId), invoiceId, dian())).status;
    },
    async listPendingRequests(limit) {
      const rows = await db
        .select({ requestId: invoiceRequests.id, projectId: invoiceRequests.projectId })
        .from(invoiceRequests)
        .where(eq(invoiceRequests.status, "pending"))
        .orderBy(asc(invoiceRequests.createdAt), asc(invoiceRequests.id))
        .limit(limit);
      return rows;
    },
    listUnsentInvoices: (limit) => listInvoices(db, ["draft", "signed"], limit),
    listSentInvoices: (limit) => listInvoices(db, ["sent"], limit),
    async releaseWaitingCreditNotes({ projectId, invoiceId }) {
      const [invoice] = await db
        .select({ lotId: invoices.lotId })
        .from(invoices)
        .where(and(eq(invoices.projectId, projectId), eq(invoices.id, invoiceId)));
      if (!invoice) return 0;
      const waiting = await pendingCreditNoteRequestsOfLot(db, projectId, invoice.lotId);
      const notify = options.notifyCreditNote ?? notifyCreditNoteRequested;
      // Un id de evento por solicitud y factura aceptada: el primer aviso de la solicitud ya se usó.
      for (const requestId of waiting) await notify({ projectId, requestId }, `credit-note-${requestId}-after-${invoiceId}`);
      return waiting.length;
    },
    async processCreditNoteRequest({ requestId }) {
      const processed = await processCreditNoteRequest(db, requestId, { issuer: options.issuer, now: now() });
      return processed.status === "done" ? { status: "done", creditNoteIds: processed.creditNoteIds } : { status: processed.status, creditNoteIds: [] };
    },
    async signCreditNote({ projectId, creditNoteId }) {
      await signCreditNote(db, systemInvoicingActor(projectId), creditNoteId, {
        config: options.config,
        issuer: options.issuer,
        piiKeyring: options.piiKeyring,
        now: now(),
      });
    },
    async sendCreditNote({ projectId, creditNoteId }) {
      return (await sendCreditNote(db, systemInvoicingActor(projectId), creditNoteId, dian())).status;
    },
    async checkCreditNote({ projectId, creditNoteId }) {
      return (await checkCreditNoteStatus(db, systemInvoicingActor(projectId), creditNoteId, dian())).status;
    },
    async listPendingCreditNoteRequests(limit) {
      return db
        .select({ requestId: creditNoteRequests.id, projectId: creditNoteRequests.projectId })
        .from(creditNoteRequests)
        .where(eq(creditNoteRequests.status, "pending"))
        .orderBy(asc(creditNoteRequests.createdAt), asc(creditNoteRequests.id))
        .limit(limit);
    },
    listUnsentCreditNotes: (limit) => listCreditNotes(db, ["draft", "signed"], limit),
    listSentCreditNotes: (limit) => listCreditNotes(db, ["sent"], limit),
    alertStaleDocuments: (limit) => alertStaleDocuments(db, new Date(now().getTime() - STALE_AFTER_MS), limit),
    async attachDocument({ projectId, kind, id }) {
      const actor = systemInvoicingActor(projectId);
      await ensureAttachedDocument(db, actor, { kind, id }, { config: options.config, issuer: options.issuer, now: now() });
      await prepareDelivery(db, actor, { kind, id });
    },
    deliverDocument: ({ projectId, kind, id }) => deliverDocument(db, systemInvoicingActor(projectId), { kind, id }, delivery(), now),
    listUndeliveredDocuments: (limit) => listUndeliveredDocuments(db, delivery() !== null, limit),
  };
}

/**
 * Aceptados sin AttachedDocument o sin fila de entrega (el paso posterior a la
 * aceptación no terminó) y, si hay proveedor, las entregas aún pendientes.
 */
async function listUndeliveredDocuments(db: Db, withProvider: boolean, limit: number): Promise<DocumentJobRef[]> {
  const undeliveredInvoice = sql`(not exists (select 1 from ${invoiceDocuments} where ${invoiceDocuments.invoiceId} = ${invoices.id} and ${invoiceDocuments.kind} = 'attached_document')
    or not exists (select 1 from ${documentDeliveries} where ${documentDeliveries.invoiceId} = ${invoices.id})
    ${withProvider ? sql`or exists (select 1 from ${documentDeliveries} where ${documentDeliveries.invoiceId} = ${invoices.id} and ${documentDeliveries.status} = 'pending_delivery')` : sql``})`;
  const undeliveredNote = sql`(not exists (select 1 from ${creditNoteDocuments} where ${creditNoteDocuments.creditNoteId} = ${creditNotes.id} and ${creditNoteDocuments.kind} = 'attached_document')
    or not exists (select 1 from ${documentDeliveries} where ${documentDeliveries.creditNoteId} = ${creditNotes.id})
    ${withProvider ? sql`or exists (select 1 from ${documentDeliveries} where ${documentDeliveries.creditNoteId} = ${creditNotes.id} and ${documentDeliveries.status} = 'pending_delivery')` : sql``})`;
  const [invoiceRows, noteRows] = await Promise.all([
    db
      .select({ id: invoices.id, projectId: invoices.projectId })
      .from(invoices)
      .where(and(eq(invoices.dianStatus, "accepted"), undeliveredInvoice))
      .orderBy(asc(invoices.createdAt), asc(invoices.id))
      .limit(limit),
    db
      .select({ id: creditNotes.id, projectId: creditNotes.projectId })
      .from(creditNotes)
      .where(and(eq(creditNotes.dianStatus, "accepted"), undeliveredNote))
      .orderBy(asc(creditNotes.createdAt), asc(creditNotes.id))
      .limit(limit),
  ]);
  return [
    ...invoiceRows.map((r) => ({ ...r, kind: "invoice" as const })),
    ...noteRows.map((r) => ({ ...r, kind: "credit_note" as const })),
  ];
}

async function listCreditNotes(db: Db, statuses: DianStatus[], limit: number): Promise<CreditNoteRef[]> {
  return db
    .select({ creditNoteId: creditNotes.id, projectId: creditNotes.projectId })
    .from(creditNotes)
    .where(inArray(creditNotes.dianStatus, statuses))
    .orderBy(asc(creditNotes.createdAt), asc(creditNotes.id))
    .limit(limit);
}

const PENDING_STATUSES: DianStatus[] = ["draft", "signed", "sent"];

/** Facturas y notas creadas antes de `before`, aún sin aceptar ni rechazar y sin su alerta `dian_stale`. */
async function alertStaleDocuments(db: Db, before: Date, limit: number): Promise<number> {
  const noAlert = (kind: "invoice" | "credit_note", table: typeof invoices | typeof creditNotes) =>
    sql`not exists (select 1 from ${paymentAlerts} where ${paymentAlerts.dedupeKey} = concat(${table.projectId}, ${`:dian-stale:${kind}:`}, ${table.id}))`;
  const [staleInvoices, staleNotes] = await Promise.all([
    db
      .select({ id: invoices.id, projectId: invoices.projectId, lotId: invoices.lotId, prefix: invoices.prefix, number: invoices.number, paymentId: invoices.paymentId })
      .from(invoices)
      .where(and(inArray(invoices.dianStatus, PENDING_STATUSES), lt(invoices.createdAt, before), noAlert("invoice", invoices)))
      .orderBy(asc(invoices.createdAt))
      .limit(limit),
    db
      .select({ id: creditNotes.id, projectId: creditNotes.projectId, lotId: creditNotes.lotId, prefix: creditNotes.prefix, number: creditNotes.number })
      .from(creditNotes)
      .where(and(inArray(creditNotes.dianStatus, PENDING_STATUSES), lt(creditNotes.createdAt, before), noAlert("credit_note", creditNotes)))
      .orderBy(asc(creditNotes.createdAt))
      .limit(limit),
  ]);
  let opened = 0;
  for (const i of staleInvoices) {
    if (await alertStaleDocument(db, { ...i, kind: "invoice", label: `${i.prefix}${i.number}` })) opened += 1;
  }
  for (const n of staleNotes) {
    if (await alertStaleDocument(db, { ...n, kind: "credit_note", label: `${n.prefix}${n.number}`, paymentId: null })) opened += 1;
  }
  return opened;
}

async function listInvoices(db: Db, statuses: DianStatus[], limit: number): Promise<InvoiceRef[]> {
  return db
    .select({ invoiceId: invoices.id, projectId: invoices.projectId })
    .from(invoices)
    .where(inArray(invoices.dianStatus, statuses))
    .orderBy(asc(invoices.createdAt), asc(invoices.id))
    .limit(limit);
}
