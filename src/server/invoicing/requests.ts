import "server-only";

import { and, asc, desc, eq, lte, sql } from "drizzle-orm";
import { z } from "zod";

import { FEE_CONCEPT_LABELS, type FeeKind } from "@/config/fees";
import { type InvoiceIssuer, parseInvoiceIssuer } from "@/config/fiscal";
import {
  adjustments,
  fees,
  type INVOICE_LINE_CONCEPTS,
  invoiceLines,
  invoiceRequests,
  invoices,
  lotCreditApplications,
  lotCreditMovements,
  lotCredits,
  paymentAllocations,
  paymentIntents,
  payments,
  reservations,
  reservationZones,
  vatRates,
} from "@/db/schema";
import { formatDate, formatPeriodDay, toBogotaDay } from "@/lib/dates";

import { recordSystemAudit } from "../audit";
import type { Db } from "../auth/types";
import type { PiiKeyring } from "../crypto/pii";
import { safeErrorDetail, uniqueViolation } from "../errors";
import { compareForAllocation } from "../payments/allocation";
import { inTransaction } from "../transaction";

import { alertInvoiceFailure } from "./alerts";
import { customerDocumentForInvoice } from "./customer-document";
import { InvoicingError } from "./errors";
import { assignInvoiceNumber } from "./numbering";
import { splitVat } from "./tax";

/**
 * Factura electrónica de cada pago aprobado, y de cada aplicación de un saldo a
 * favor de origen rebaja, en dos pasos:
 * 1. La transacción del pago (pago + saldo + comprobante + imputación) o de la
 *    aplicación solo inserta una solicitud pendiente (`enqueueInvoiceRequest`,
 *    `enqueueApplicationInvoiceRequest`): ni numeración ni validación fiscal, así
 *    que la facturación nunca impide ni deshace un pago ni una aplicación.
 * 2. `processInvoiceRequest`, en su propia transacción, crea la factura con
 *    exactamente lo que el pago imputó o la aplicación aplicó. Firmar y enviar
 *    son pasos aparte.
 *
 * El saldo a favor de origen anticipo no se factura al aplicarse: ya se facturó
 * en su pago (línea de anticipo). El de una rebaja sí: la nota crédito de la
 * rebaja lo descontó de la factura del pago, y aplicarlo a una cuota es cobrarla.
 */

type LineConcept = (typeof INVOICE_LINE_CONCEPTS)[number];

const FEE_CONCEPT: Record<FeeKind, LineConcept> = {
  ordinary: "ordinary_fee",
  extraordinary: "extraordinary_fee",
  fine: "fine",
};

/** Texto de la línea del anticipo (excedente del pago que queda como saldo a favor). */
export const ADVANCE_LINE_DESCRIPTION = "Anticipo cuota de administración";

/** Línea de la factura del pago de una reserva: la zona y el día (Bogotá), sin datos personales. */
export function reservationLineDescription(zoneName: string, start: Date): string {
  return `Reserva de zona común · ${zoneName} · ${formatDate(start)}`;
}

/** Opciones para pruebas y para el proceso en segundo plano. */
export type InvoiceRequestOptions = {
  /** Datos fiscales del emisor; por defecto, la configuración del cliente (`src/config/fiscal.ts`). */
  issuer?: unknown;
  /** Llaves de la cédula cifrada; por defecto, PII_ENCRYPTION_KEY. */
  piiKeyring?: PiiKeyring;
  /** Momento del proceso; por defecto, ahora. */
  now?: Date;
};

/** Valida los datos fiscales del emisor: sin ellos no se crea ninguna factura. */
function requireIssuer(raw: unknown): InvoiceIssuer {
  const parsed = raw === undefined ? parseInvoiceIssuer() : parseInvoiceIssuer(raw);
  if (!parsed.ok) {
    throw new InvoicingError("issuer_incomplete", `Datos fiscales del emisor incompletos: ${parsed.problems.join(" ")}`);
  }
  return parsed.issuer;
}

/** Tarifa del IVA vigente en el proyecto el día `day` (la de `valid_from` más reciente que no lo supere). */
export async function vatRateOn(db: Db, projectId: string, day: string): Promise<string> {
  const [row] = await db
    .select({ ratePct: vatRates.ratePct })
    .from(vatRates)
    .where(and(eq(vatRates.projectId, projectId), lte(vatRates.validFrom, day)))
    .orderBy(desc(vatRates.validFrom))
    .limit(1);
  if (!row) throw new InvoicingError("vat_rate_missing", `No hay una tarifa de IVA vigente en el proyecto para ${day}.`);
  return row.ratePct;
}

const periodOfOrigin = (period: string) => `periodo de origen: ${formatPeriodDay(period).toLowerCase()}`;

/** Línea del capital de una cuota o multa, con su periodo de origen. */
export function chargeLineDescription(fee: { kind: FeeKind; period: string }): string {
  return `${FEE_CONCEPT_LABELS[fee.kind]} · ${periodOfOrigin(fee.period)}`;
}

/** Línea de los intereses de mora de una cuota, con el periodo de origen de la cuota. */
export function interestLineDescription(fee: { kind: FeeKind; period: string }): string {
  return `Intereses de mora · ${FEE_CONCEPT_LABELS[fee.kind]} · ${periodOfOrigin(fee.period)}`;
}

type Allocation = { feeId: string; kind: FeeKind; period: string; interest: number; capital: number };
type LineItem = { concept: LineConcept; feeId: string | null; description: string; total: number };

/**
 * Líneas de la factura de un pago, en el orden de la imputación: primero la
 * mora de cada cuota y luego el capital, desde la cuota más antigua (el mismo
 * orden de `allocatePayment`); al final, el anticipo si quedó saldo a favor.
 */
export function paymentInvoiceItems(allocations: readonly Allocation[], advance: number): LineItem[] {
  const sorted = [...allocations].sort(compareForAllocation);
  return [
    ...sorted
      .filter((a) => a.interest > 0)
      .map((a) => ({ concept: "late_interest" as const, feeId: a.feeId, description: interestLineDescription(a), total: a.interest })),
    ...sorted
      .filter((a) => a.capital > 0)
      .map((a) => ({ concept: FEE_CONCEPT[a.kind], feeId: a.feeId, description: chargeLineDescription(a), total: a.capital })),
    ...(advance > 0 ? [{ concept: "advance_payment" as const, feeId: null, description: ADVANCE_LINE_DESCRIPTION, total: advance }] : []),
  ];
}

/** Separa el IVA línea por línea (IVA incluido): los totales de la factura son la suma de sus líneas. */
function buildLines(items: LineItem[], ratePct: string) {
  const lines = items.map((item, index) => {
    const { base, vat } = splitVat(item.total, ratePct);
    return { ...item, lineNumber: index + 1, base, vat, vatRatePct: ratePct };
  });
  const sum = (pick: (l: (typeof lines)[number]) => number) => lines.reduce((acc, l) => acc + pick(l), 0);
  return { lines, subtotal: sum((l) => l.base), vat: sum((l) => l.vat), total: sum((l) => l.total) };
}

/**
 * Paso 1, dentro de la transacción del pago: solo la solicitud pendiente.
 * Idempotente por pago (`invoice_requests_payment_unique`).
 */
export async function enqueueInvoiceRequest(tx: Db, payment: { projectId: string; lotId: string; paymentId: string }): Promise<void> {
  await tx
    .insert(invoiceRequests)
    .values({ id: crypto.randomUUID(), ...payment })
    .onDuplicateKeyUpdate({ set: { paymentId: sql`${invoiceRequests.paymentId}` } });
}

/**
 * ¿El saldo a favor es de origen rebaja (un ajuste `credit_note`)? Solo ese se
 * factura al aplicarse.
 */
export async function isRebateCredit(tx: Db, scope: { projectId: string; lotId: string }, lotCreditId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: lotCredits.id })
    .from(lotCredits)
    .innerJoin(adjustments, and(eq(adjustments.projectId, lotCredits.projectId), eq(adjustments.id, lotCredits.adjustmentId)))
    .where(
      and(
        eq(lotCredits.projectId, scope.projectId),
        eq(lotCredits.lotId, scope.lotId),
        eq(lotCredits.id, lotCreditId),
        eq(adjustments.kind, "credit_note"),
      ),
    );
  return row !== undefined;
}

/**
 * Paso 1, dentro de la transacción de la aplicación de un saldo a favor de
 * rebaja: solo la solicitud pendiente. Idempotente por aplicación
 * (`invoice_requests_credit_application_unique`). Devuelve el id de la solicitud.
 */
export async function enqueueApplicationInvoiceRequest(
  tx: Db,
  application: { projectId: string; lotId: string; movementId: string },
): Promise<string> {
  // Sin `on duplicate key update`: una solicitud ya resuelta no admite ni un UPDATE vacío (trigger).
  const existing = async () => {
    const [row] = await tx
      .select({ id: invoiceRequests.id })
      .from(invoiceRequests)
      .where(and(eq(invoiceRequests.projectId, application.projectId), eq(invoiceRequests.creditApplicationId, application.movementId)));
    return row?.id;
  };
  const found = await existing();
  if (found) return found;
  const id = crypto.randomUUID();
  try {
    await tx
      .insert(invoiceRequests)
      .values({ id, projectId: application.projectId, lotId: application.lotId, creditApplicationId: application.movementId });
  } catch (error) {
    if (uniqueViolation(error) !== "invoice_requests_credit_application_unique") throw error;
    const raced = await existing();
    if (!raced) throw error;
    return raced;
  }
  return id;
}

/** ¿La aplicación ya tiene solicitud de factura? Entonces no se puede anular. */
export async function applicationHasInvoice(tx: Db, projectId: string, movementId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: invoiceRequests.id })
    .from(invoiceRequests)
    .where(and(eq(invoiceRequests.projectId, projectId), eq(invoiceRequests.creditApplicationId, movementId)));
  return row !== undefined;
}

export type ProcessedInvoiceRequest = {
  requestId: string;
  invoiceId: string;
  prefix: string;
  number: number;
  /** false si la solicitud ya estaba resuelta: no se creó otra factura. */
  created: boolean;
};

/** Crea la factura de la solicitud dentro de `tx` (con la solicitud ya bloqueada y pendiente). */
/** Líneas del pago de cuotas: su imputación (mora y capital por cuota) y el anticipo, si sobró. */
async function feeInvoiceItems(tx: Db, projectId: string, paymentId: string): Promise<LineItem[]> {
  const allocations = await tx
    .select({
      feeId: paymentAllocations.feeId,
      interest: paymentAllocations.interest,
      capital: paymentAllocations.capital,
      kind: fees.kind,
      period: fees.period,
    })
    .from(paymentAllocations)
    .innerJoin(fees, and(eq(fees.projectId, paymentAllocations.projectId), eq(fees.id, paymentAllocations.feeId)))
    .where(and(eq(paymentAllocations.projectId, projectId), eq(paymentAllocations.paymentId, paymentId)));
  const [credit] = await tx
    .select({ amount: lotCredits.amount })
    .from(lotCredits)
    .where(and(eq(lotCredits.projectId, projectId), eq(lotCredits.paymentId, paymentId)));
  return paymentInvoiceItems(allocations, credit?.amount ?? 0);
}

/** Línea única del pago de una reserva: su valor, con el IVA incluido y sin cuota. */
async function reservationInvoiceItems(tx: Db, projectId: string, reservationId: string | null, amount: number): Promise<LineItem[]> {
  if (!reservationId) throw new InvoicingError("inconsistent_data", "El pago de reserva no tiene reserva.");
  const [reservation] = await tx
    .select({ start: reservations.startsAt, zoneName: reservationZones.name })
    .from(reservations)
    .innerJoin(reservationZones, and(eq(reservationZones.projectId, reservations.projectId), eq(reservationZones.id, reservations.zoneId)))
    .where(and(eq(reservations.projectId, projectId), eq(reservations.id, reservationId)));
  if (!reservation) throw new InvoicingError("inconsistent_data", "La reserva del pago no existe en su proyecto.");
  return [{ concept: "reservation", feeId: null, description: reservationLineDescription(reservation.zoneName, reservation.start), total: amount }];
}

async function createPaymentInvoice(
  tx: Db,
  request: { id: string; projectId: string; lotId: string; paymentId: string },
  issuer: unknown,
  options: InvoiceRequestOptions,
  now: Date,
): Promise<{ invoiceId: string; prefix: string; number: number }> {
  requireIssuer(issuer);
  const { projectId, lotId, paymentId } = request;

  const [payment] = await tx
    .select({
      amount: payments.amount,
      paidAt: payments.paidAt,
      residentId: paymentIntents.residentId,
      purpose: paymentIntents.purpose,
      reservationId: paymentIntents.reservationId,
    })
    .from(payments)
    .innerJoin(paymentIntents, and(eq(paymentIntents.projectId, payments.projectId), eq(paymentIntents.id, payments.intentId)))
    .where(and(eq(payments.projectId, projectId), eq(payments.lotId, lotId), eq(payments.id, paymentId)));
  if (!payment) throw new InvoicingError("inconsistent_data", "El pago de la solicitud no existe en su proyecto.");

  const items =
    payment.purpose === "reservation"
      ? await reservationInvoiceItems(tx, projectId, payment.reservationId, payment.amount)
      : await feeInvoiceItems(tx, projectId, paymentId);

  // Lo facturado es exactamente lo pagado: imputación + anticipo, o el valor de la reserva.
  const billed = items.reduce((acc, i) => acc + i.total, 0);
  if (items.length === 0 || billed !== payment.amount) {
    throw new InvoicingError("inconsistent_data", "La imputación del pago no suma su valor: no se factura.");
  }

  const invoiceId = crypto.randomUUID();
  // Sin cédula no hay factura (el error lo dice sin el valor); el uso queda en audit_log.
  await customerDocumentForInvoice(tx, { projectId, residentId: payment.residentId, invoiceId }, options.piiKeyring);

  const ratePct = await vatRateOn(tx, projectId, toBogotaDay(payment.paidAt));
  const { lines, subtotal, vat, total } = buildLines(items, ratePct);
  // La emisión se fija al firmar; se numera con la resolución vigente hoy.
  const { rangeId, prefix, number } = await assignInvoiceNumber(tx, projectId, toBogotaDay(now));
  await tx.insert(invoices).values({
    id: invoiceId,
    projectId,
    lotId,
    paymentId,
    residentId: payment.residentId,
    numberingRangeId: rangeId,
    prefix,
    number,
    subtotal,
    vat,
    total,
    createdBy: null,
  });
  await tx.insert(invoiceLines).values(
    lines.map((l) => ({
      projectId,
      invoiceId,
      paymentId,
      lineNumber: l.lineNumber,
      concept: l.concept,
      feeId: l.feeId,
      description: l.description,
      base: l.base,
      vatRatePct: l.vatRatePct,
      vat: l.vat,
      total: l.total,
    })),
  );
  await recordSystemAudit(tx, {
    projectId,
    action: "invoice.drafted",
    entityType: "invoice",
    entityId: invoiceId,
    after: {
      lotId,
      paymentId,
      residentId: payment.residentId,
      requestId: request.id,
      prefix,
      number,
      vatRatePct: ratePct,
      subtotal,
      vat,
      total,
      lines: lines.map((l) => ({ concept: l.concept, feeId: l.feeId, total: l.total })),
    },
  });
  return { invoiceId, prefix, number };
}

/**
 * Crea la factura de la aplicación de un saldo a favor de rebaja dentro de `tx`
 * (con la solicitud ya bloqueada y pendiente): una línea por cuota con su
 * periodo de origen (y, si la aplicación cubrió mora, su línea de intereses,
 * como en la de un pago). Adquiriente: el residente del pago rebajado. IVA: la
 * tarifa vigente el día de la aplicación.
 */
async function createApplicationInvoice(
  tx: Db,
  request: { id: string; projectId: string; lotId: string; creditApplicationId: string },
  issuer: unknown,
  options: InvoiceRequestOptions,
  now: Date,
): Promise<{ invoiceId: string; prefix: string; number: number }> {
  requireIssuer(issuer);
  const { projectId, lotId, creditApplicationId } = request;

  const [movement] = await tx
    .select({
      kind: lotCreditMovements.kind,
      amount: lotCreditMovements.amount,
      appliedAt: lotCreditMovements.createdAt,
      lotCreditId: lotCreditMovements.lotCreditId,
      adjustmentKind: adjustments.kind,
      rebatedPaymentId: adjustments.paymentId,
      residentId: paymentIntents.residentId,
    })
    .from(lotCreditMovements)
    .innerJoin(lotCredits, and(eq(lotCredits.projectId, lotCreditMovements.projectId), eq(lotCredits.id, lotCreditMovements.lotCreditId)))
    .innerJoin(adjustments, and(eq(adjustments.projectId, lotCredits.projectId), eq(adjustments.id, lotCredits.adjustmentId)))
    .innerJoin(payments, and(eq(payments.projectId, adjustments.projectId), eq(payments.id, adjustments.paymentId)))
    .innerJoin(paymentIntents, and(eq(paymentIntents.projectId, payments.projectId), eq(paymentIntents.id, payments.intentId)))
    .where(and(eq(lotCreditMovements.projectId, projectId), eq(lotCreditMovements.lotId, lotId), eq(lotCreditMovements.id, creditApplicationId)));
  if (!movement || movement.kind !== "application" || movement.adjustmentKind !== "credit_note") {
    throw new InvoicingError("inconsistent_data", "La solicitud no es de una aplicación de un saldo a favor de origen rebaja.");
  }

  const applied = await tx
    .select({
      feeId: lotCreditApplications.feeId,
      interest: lotCreditApplications.interest,
      capital: lotCreditApplications.capital,
      kind: fees.kind,
      period: fees.period,
    })
    .from(lotCreditApplications)
    .innerJoin(fees, and(eq(fees.projectId, lotCreditApplications.projectId), eq(fees.id, lotCreditApplications.feeId)))
    .where(and(eq(lotCreditApplications.projectId, projectId), eq(lotCreditApplications.movementId, creditApplicationId)));
  const items = paymentInvoiceItems(applied, 0);
  const billed = items.reduce((acc, i) => acc + i.total, 0);
  if (items.length === 0 || billed !== movement.amount) {
    throw new InvoicingError("inconsistent_data", "Lo aplicado a las cuotas no suma el valor de la aplicación: no se factura.");
  }

  const invoiceId = crypto.randomUUID();
  await customerDocumentForInvoice(tx, { projectId, residentId: movement.residentId, invoiceId }, options.piiKeyring);

  const ratePct = await vatRateOn(tx, projectId, toBogotaDay(movement.appliedAt));
  const { lines, subtotal, vat, total } = buildLines(items, ratePct);
  const { rangeId, prefix, number } = await assignInvoiceNumber(tx, projectId, toBogotaDay(now));
  await tx.insert(invoices).values({
    id: invoiceId,
    projectId,
    lotId,
    creditApplicationId,
    residentId: movement.residentId,
    numberingRangeId: rangeId,
    prefix,
    number,
    subtotal,
    vat,
    total,
    createdBy: null,
  });
  await tx.insert(invoiceLines).values(
    lines.map((l) => ({
      projectId,
      invoiceId,
      creditApplicationId,
      lineNumber: l.lineNumber,
      concept: l.concept,
      feeId: l.feeId,
      description: l.description,
      base: l.base,
      vatRatePct: l.vatRatePct,
      vat: l.vat,
      total: l.total,
    })),
  );
  await recordSystemAudit(tx, {
    projectId,
    action: "invoice.drafted",
    entityType: "invoice",
    entityId: invoiceId,
    after: {
      lotId,
      creditApplicationId,
      lotCreditId: movement.lotCreditId,
      rebatedPaymentId: movement.rebatedPaymentId,
      residentId: movement.residentId,
      requestId: request.id,
      prefix,
      number,
      vatRatePct: ratePct,
      subtotal,
      vat,
      total,
      lines: lines.map((l) => ({ concept: l.concept, feeId: l.feeId, total: l.total })),
    },
  });
  return { invoiceId, prefix, number };
}

const requestIdSchema = z.uuid();

/**
 * Paso 2: crea la factura de un pago, en su propia transacción con reintento:
 * valida los datos fiscales, descifra la cédula del residente que pagó, asigna
 * el consecutivo, crea la factura y sus líneas y marca la solicitud como
 * resuelta, todo en `audit_log`. Idempotente: una solicitud resuelta devuelve
 * su factura sin crear otra; la solicitud bloqueada serializa dos procesos.
 *
 * Si falla, se deshace todo, la solicitud suma un intento y guarda el error (sin
 * datos personales) y se abre la alerta `invoice_failed`. Nunca toca el pago.
 */
export async function processInvoiceRequest(
  db: Db,
  requestId: unknown,
  options: InvoiceRequestOptions = {},
): Promise<ProcessedInvoiceRequest> {
  const id = requestIdSchema.parse(requestId);
  const now = options.now ?? new Date();
  try {
    return await inTransaction(db, async (tx) => {
      const [request] = await tx
        .select({
          id: invoiceRequests.id,
          projectId: invoiceRequests.projectId,
          lotId: invoiceRequests.lotId,
          paymentId: invoiceRequests.paymentId,
          creditApplicationId: invoiceRequests.creditApplicationId,
          status: invoiceRequests.status,
          invoiceId: invoiceRequests.invoiceId,
        })
        .from(invoiceRequests)
        .where(eq(invoiceRequests.id, id))
        .for("update");
      if (!request) throw new InvoicingError("inconsistent_data", "La solicitud de factura no existe.");
      if (request.status === "done" && request.invoiceId) {
        const [invoice] = await tx
          .select({ prefix: invoices.prefix, number: invoices.number })
          .from(invoices)
          .where(and(eq(invoices.projectId, request.projectId), eq(invoices.id, request.invoiceId)));
        if (!invoice) throw new InvoicingError("inconsistent_data", "La factura de la solicitud no existe.");
        return { requestId: id, invoiceId: request.invoiceId, ...invoice, created: false };
      }

      const { paymentId, creditApplicationId } = request;
      const created = paymentId
        ? await createPaymentInvoice(tx, { ...request, paymentId }, options.issuer, options, now)
        : creditApplicationId
          ? await createApplicationInvoice(tx, { ...request, creditApplicationId }, options.issuer, options, now)
          : null;
      if (!created) throw new InvoicingError("inconsistent_data", "La solicitud de factura no tiene pago ni aplicación.");
      await tx
        .update(invoiceRequests)
        .set({ status: "done", invoiceId: created.invoiceId, processedAt: now, lastAttemptAt: now, attempts: sql`${invoiceRequests.attempts} + 1`, lastError: null })
        .where(eq(invoiceRequests.id, id));
      return { requestId: id, ...created, created: true };
    });
  } catch (error) {
    await recordFailure(db, id, error, now);
    throw error;
  }
}

/** Fuera de la transacción deshecha: suma el intento, guarda el error y alerta a la administración. */
async function recordFailure(db: Db, requestId: string, error: unknown, now: Date): Promise<void> {
  const failure =
    error instanceof InvoicingError
      ? error
      : new InvoicingError("inconsistent_data", `Error inesperado al facturar: ${safeErrorDetail(error)}`);
  try {
    const request = await inTransaction(db, async (tx) => {
      const [row] = await tx
        .select({
          projectId: invoiceRequests.projectId,
          lotId: invoiceRequests.lotId,
          paymentId: invoiceRequests.paymentId,
          creditApplicationId: invoiceRequests.creditApplicationId,
          status: invoiceRequests.status,
        })
        .from(invoiceRequests)
        .where(eq(invoiceRequests.id, requestId))
        .for("update");
      if (!row || row.status !== "pending") return null;
      await tx
        .update(invoiceRequests)
        .set({ attempts: sql`${invoiceRequests.attempts} + 1`, lastError: failure.message.slice(0, 1000), lastAttemptAt: now })
        .where(eq(invoiceRequests.id, requestId));
      return row;
    });
    if (!request) return;
    await alertInvoiceFailure(
      db,
      {
        projectId: request.projectId,
        lotId: request.lotId,
        requestId,
        paymentId: request.paymentId,
        label: request.paymentId ? "del pago" : "de la aplicación de saldo a favor",
      },
      failure,
    );
  } catch (recordError) {
    // El registro del fallo es un aviso: si falla, se informa sin datos personales y sigue el error original.
    console.error(`[facturación] no se pudo registrar el fallo de la solicitud: ${safeErrorDetail(recordError)}`);
  }
}

export type PendingInvoiceRequestsResult = { processed: number; failed: number };

/**
 * Procesa las solicitudes pendientes de un proyecto, de la más antigua a la más
 * reciente. Un fallo no detiene las demás (queda registrado y alertado). Lo
 * llamará Inngest en la Fase 2c.
 */
export async function processPendingInvoiceRequests(
  db: Db,
  projectId: unknown,
  options: InvoiceRequestOptions & { limit?: number } = {},
): Promise<PendingInvoiceRequestsResult> {
  const project = z.uuid().parse(projectId);
  const pending = await db
    .select({ id: invoiceRequests.id })
    .from(invoiceRequests)
    .where(and(eq(invoiceRequests.projectId, project), eq(invoiceRequests.status, "pending")))
    .orderBy(asc(invoiceRequests.createdAt), asc(invoiceRequests.id))
    .limit(options.limit ?? 100);
  const result = { processed: 0, failed: 0 };
  for (const { id } of pending) {
    try {
      await processInvoiceRequest(db, id, options);
      result.processed += 1;
    } catch {
      result.failed += 1;
    }
  }
  return result;
}
