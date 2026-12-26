import "server-only";

import { and, asc, desc, eq, inArray, or, type SQL, sql } from "drizzle-orm";

import type { AdjustmentKind } from "@/config/adjustments";
import { EXPORT_ROLES, STAFF_ROLES } from "@/config/roles";
import type { FeeKind } from "@/config/fees";
import type { PaymentRecordStatus } from "@/config/payments";
import { PAGE_SIZE } from "@/config/lots";
import {
  adjustments,
  auditLog,
  fees,
  lotCreditApplications,
  lotCreditMovements,
  lotCredits,
  lots,
  paymentAlerts,
  paymentAllocations,
  paymentIntents,
  payments,
  paymentWebhookEvents,
  projects,
  receipts,
  reservations,
  reservationZones,
  residents,
} from "@/db/schema";
import { parseUtcDateTime } from "@/lib/dates";
import type { PaymentFilters } from "@/lib/validation/payment-filters";

import { recordAudit } from "../audit";
import type { ResidentSession } from "../auth/resident-session";
import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { sumInt, toSafeInteger } from "../db-values";
import { UserError } from "../errors";
import { assertRole } from "../session";

/**
 * Pagos del panel, del portal y de la exportación. Una fila por transacción de
 * la pasarela asociada a un intento, con su estado DERIVADO de datos inmutables:
 * - Aplicado: hay pago y no tiene reversión.
 * - Anulado: hay pago y un ajuste `payment_reversal` (el comprobante no se toca).
 * - Pendiente de aplicar: aprobado, sin aplicar (p. ej. faltaba el IBC).
 * - Rechazado: Wompi la rechazó, anuló antes de aplicarse o falló.
 * Las transacciones aún pendientes en Wompi o con datos que no coinciden no son
 * pagos: van en Alertas de pagos.
 */

export type PaymentRecord = {
  /** Id del intento: identifica la fila y su detalle. */
  id: string;
  paymentId: string | null;
  date: Date;
  lotId: string;
  blockNumber: string;
  lotNumber: string;
  residentName: string;
  reference: string;
  transactionId: string;
  paymentMethod: string | null;
  amount: number;
  capital: number;
  interest: number;
  /** Saldo a favor que generó el pago. */
  credit: number;
  /** Valor de reserva que pagó (concepto «Reserva»); 0 en los pagos de cuotas. */
  reservation: number;
  /** Zona de la reserva pagada; null en los pagos de cuotas. */
  zoneName: string | null;
  receiptNumber: number | null;
  status: PaymentRecordStatus;
  /** Ajuste de reversión, si está anulado. */
  reversalId: string | null;
  reversalReason: string | null;
};

export type PaymentTotals = {
  count: number;
  /** Aplicados (sin los anulados): capital + intereses + saldos a favor + reservas. */
  collected: number;
  capital: number;
  interest: number;
  credit: number;
  /** Pagos de reservas aplicados: aparte de cuotas, mora y saldo a favor. */
  reservation: number;
  reversedCount: number;
  reversedAmount: number;
};

/** Consulta base del proyecto: un subquery con el estado y la fecha ya derivados. */
function recordsQuery(db: Db, projectId: string) {
  const allocated = db
    .select({
      paymentId: paymentAllocations.paymentId,
      interest: sql<string>`sum(${paymentAllocations.interest})`.as("alloc_interest"),
      capital: sql<string>`sum(${paymentAllocations.capital})`.as("alloc_capital"),
    })
    .from(paymentAllocations)
    .where(eq(paymentAllocations.projectId, projectId))
    .groupBy(paymentAllocations.paymentId)
    .as("allocated");

  const status = sql<PaymentRecordStatus | null>`case
    when ${payments.id} is not null and ${adjustments.id} is not null then 'reversed'
    when ${payments.id} is not null then 'applied'
    when ${paymentIntents.status} = 'pending' and ${paymentWebhookEvents.outcome} = 'unapplied' then 'unapplied'
    when ${paymentIntents.status} in ('declined', 'voided', 'error') then 'declined'
  end`;

  return db
    .select({
      id: sql<string>`${paymentIntents.id}`.as("intent_id"),
      paymentId: sql<string | null>`${payments.id}`.as("payment_id"),
      date: sql<Date>`coalesce(${payments.paidAt}, ${paymentWebhookEvents.eventAt}, ${paymentIntents.finalizedAt}, ${paymentIntents.updatedAt})`.as(
        "record_date",
      ),
      lotId: sql<string>`${lots.id}`.as("lot_id"),
      blockNumber: lots.blockNumber,
      lotNumber: lots.lotNumber,
      residentName: residents.fullName,
      reference: paymentIntents.reference,
      transactionId: sql<string>`${paymentIntents.providerTransactionId}`.as("transaction_id"),
      paymentMethod: sql<string | null>`${payments.paymentMethod}`.as("payment_method"),
      amount: sql<string>`${paymentIntents.amount}`.as("intent_amount"),
      capital: sql<string>`coalesce(${allocated.capital}, 0)`.as("capital"),
      interest: sql<string>`coalesce(${allocated.interest}, 0)`.as("interest"),
      credit: sql<string>`coalesce(${lotCredits.amount}, 0)`.as("credit"),
      reservation: sql<string>`case when ${paymentIntents.purpose} = 'reservation' and ${payments.id} is not null then ${payments.amount} else 0 end`.as(
        "reservation_amount",
      ),
      zoneName: sql<string | null>`${reservationZones.name}`.as("zone_name"),
      receiptNumber: sql<number | null>`${receipts.number}`.as("receipt_number"),
      status: status.as("status"),
      reversalId: sql<string | null>`${adjustments.id}`.as("reversal_id"),
      reversalReason: sql<string | null>`${adjustments.reason}`.as("reversal_reason"),
    })
    .from(paymentIntents)
    .innerJoin(lots, and(eq(lots.projectId, paymentIntents.projectId), eq(lots.id, paymentIntents.lotId)))
    .innerJoin(residents, and(eq(residents.projectId, paymentIntents.projectId), eq(residents.id, paymentIntents.residentId)))
    .leftJoin(payments, and(eq(payments.projectId, paymentIntents.projectId), eq(payments.intentId, paymentIntents.id)))
    .leftJoin(allocated, eq(allocated.paymentId, payments.id))
    .leftJoin(lotCredits, and(eq(lotCredits.projectId, payments.projectId), eq(lotCredits.paymentId, payments.id)))
    .leftJoin(receipts, and(eq(receipts.projectId, payments.projectId), eq(receipts.paymentId, payments.id)))
    .leftJoin(reservations, and(eq(reservations.projectId, paymentIntents.projectId), eq(reservations.id, paymentIntents.reservationId)))
    .leftJoin(reservationZones, and(eq(reservationZones.projectId, reservations.projectId), eq(reservationZones.id, reservations.zoneId)))
    .leftJoin(
      adjustments,
      and(
        eq(adjustments.projectId, payments.projectId),
        eq(adjustments.paymentId, payments.id),
        eq(adjustments.kind, "payment_reversal"),
      ),
    )
    .leftJoin(
      paymentWebhookEvents,
      and(
        eq(paymentWebhookEvents.provider, "wompi"),
        eq(paymentWebhookEvents.providerTransactionId, paymentIntents.providerTransactionId),
      ),
    )
    .where(and(eq(paymentIntents.projectId, projectId), sql`${paymentIntents.providerTransactionId} is not null`))
    .as("records");
}

type Records = ReturnType<typeof recordsQuery>;

/**
 * Día de Bogotá de una marca de tiempo guardada en UTC, en SQL. Desfase fijo: Colombia no
 * tiene horario de verano, y así no se depende de las tablas de zonas horarias de MariaDB.
 */
const BOGOTA_UTC_OFFSET = "-05:00";
const bogotaDay = (value: SQL | Records["date"]) => sql`date(convert_tz(${value}, '+00:00', ${BOGOTA_UTC_OFFSET}))`;
/** Fecha `YYYY-MM-DD` del filtro como `date` de SQL. */
const sqlDate = (value: string) => sql`cast(${value} as date)`;

function whereRecords(r: Records, filters: Omit<PaymentFilters, "page">, lotId?: string): SQL | undefined {
  const conditions: SQL[] = [sql`${r.status} is not null`];
  if (lotId) conditions.push(eq(r.lotId, lotId));
  if (filters.from) conditions.push(sql`${bogotaDay(r.date)} >= ${sqlDate(filters.from)}`);
  if (filters.to) conditions.push(sql`${bogotaDay(r.date)} <= ${sqlDate(filters.to)}`);
  if (filters.status) conditions.push(sql`${r.status} = ${filters.status}`);
  if (filters.block) conditions.push(eq(r.blockNumber, filters.block));
  if (filters.q) {
    const match = or(
      sql`upper(${r.reference}) like ${`%${filters.q.replace(/[\\%_]/g, "\\$&")}%`}`,
      eq(r.lotNumber, filters.q),
      sql`concat(${r.blockNumber}, '-', ${r.lotNumber}) = ${filters.q}`,
    );
    if (match) conditions.push(match);
  }
  return and(...conditions);
}

/** Fila tal como sale de la base: las sumas pueden llegar como texto (bigint). */
type RawRecord = Omit<PaymentRecord, "capital" | "interest" | "credit" | "reservation" | "amount" | "date" | "status"> & {
  capital: string | number;
  interest: string | number;
  credit: string | number;
  reservation: string | number;
  amount: string | number;
  date: Date | string;
  status: PaymentRecordStatus | null;
};

function toRecord(r: RawRecord): PaymentRecord {
  // Las consultas filtran `status is not null`: esto no debería pasar.
  if (r.status === null) throw new Error("Fila de pago sin estado.");
  return {
    ...r,
    status: r.status,
    date: parseUtcDateTime(r.date),
    // SUM de bigint llega de MariaDB como texto decimal: conversión exacta, sin pasar por float.
    amount: toSafeInteger(r.amount),
    capital: toSafeInteger(r.capital),
    interest: toSafeInteger(r.interest),
    credit: toSafeInteger(r.credit),
    reservation: toSafeInteger(r.reservation),
    receiptNumber: r.receiptNumber === null ? null : toSafeInteger(r.receiptNumber),
  };
}

/** Página de pagos del proyecto de la sesión con los filtros dados. Lo ven todos los roles del panel. */
export async function listPaymentRecords(
  db: Db,
  session: ProjectSession,
  filters: PaymentFilters,
): Promise<{ rows: PaymentRecord[]; total: number; page: number; totals: PaymentTotals }> {
  const totals = await paymentTotals(db, session, filters);
  const page = Math.min(filters.page, Math.max(1, Math.ceil(totals.count / PAGE_SIZE)));
  const r = recordsQuery(db, session.projectId);
  const rows = await db
    .select()
    .from(r)
    .where(whereRecords(r, filters))
    .orderBy(desc(r.date), asc(r.reference))
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);
  return { rows: rows.map(toRecord), total: totals.count, page, totals };
}

/** Totales de todos los pagos del filtro (no solo de la página). */
export async function paymentTotals(db: Db, session: ProjectSession, filters: Omit<PaymentFilters, "page">): Promise<PaymentTotals> {
  const r = recordsQuery(db, session.projectId);
  const applied = sql`${r.status} = 'applied'`;
  const reversed = sql`${r.status} = 'reversed'`;
  const [row] = await db
    .select({
      count: sql`count(*)`.mapWith(toSafeInteger),
      collected: sumInt(sql`case when ${applied} then ${r.amount} end`),
      capital: sumInt(sql`case when ${applied} then ${r.capital} end`),
      interest: sumInt(sql`case when ${applied} then ${r.interest} end`),
      credit: sumInt(sql`case when ${applied} then ${r.credit} end`),
      reservation: sumInt(sql`case when ${applied} then ${r.reservation} end`),
      reversedCount: sql`count(case when ${reversed} then 1 end)`.mapWith(toSafeInteger),
      reversedAmount: sumInt(sql`case when ${reversed} then ${r.amount} end`),
    })
    .from(r)
    .where(whereRecords(r, filters));
  return {
    count: row?.count ?? 0,
    collected: row?.collected ?? 0,
    capital: row?.capital ?? 0,
    interest: row?.interest ?? 0,
    credit: row?.credit ?? 0,
    reservation: row?.reservation ?? 0,
    reversedCount: row?.reversedCount ?? 0,
    reversedAmount: row?.reversedAmount ?? 0,
  };
}

export type AllocationRow = { feeId: string; period: string; kind: FeeKind; interest: number; capital: number };

export type AdjustmentRow = {
  id: string;
  kind: AdjustmentKind;
  amount: number;
  reason: string;
  reversedInterest: number | null;
  reversedCapital: number | null;
  reversedCredit: number | null;
  /** Valor de reserva revertido (reversión del pago de una reserva). */
  reversedReservation: number | null;
  createdAt: Date;
};

export type AuditRow = {
  id: string;
  action: string;
  actorType: "user" | "resident" | "system";
  createdAt: Date;
  before: unknown;
  after: unknown;
};

export type PaymentDetail = {
  record: PaymentRecord;
  allocations: AllocationRow[];
  adjustments: AdjustmentRow[];
  audit: AuditRow[];
};

/** Detalle de un pago del proyecto de la sesión: imputación, ajustes enlazados y bitácora. */
export async function getPaymentDetail(db: Db, session: ProjectSession, intentId: string): Promise<PaymentDetail | null> {
  if (!/^[0-9a-f-]{36}$/i.test(intentId)) return null;
  const r = recordsQuery(db, session.projectId);
  const [raw] = await db.select().from(r).where(and(eq(r.id, intentId), sql`${r.status} is not null`));
  if (!raw) return null;
  const record = toRecord(raw);
  const paymentId = record.paymentId;

  const [allocations, linked] = paymentId
    ? await Promise.all([
        db
          .select({
            feeId: fees.id,
            period: fees.period,
            kind: fees.kind,
            interest: paymentAllocations.interest,
            capital: paymentAllocations.capital,
          })
          .from(paymentAllocations)
          .innerJoin(fees, and(eq(fees.projectId, paymentAllocations.projectId), eq(fees.id, paymentAllocations.feeId)))
          .where(and(eq(paymentAllocations.projectId, session.projectId), eq(paymentAllocations.paymentId, paymentId)))
          .orderBy(asc(fees.period), asc(fees.kind)),
        db
          .select({
            id: adjustments.id,
            kind: adjustments.kind,
            amount: adjustments.amount,
            reason: adjustments.reason,
            reversedInterest: adjustments.reversedInterest,
            reversedCapital: adjustments.reversedCapital,
            reversedCredit: adjustments.reversedCredit,
            reversedReservation: adjustments.reversedReservation,
            createdAt: adjustments.createdAt,
          })
          .from(adjustments)
          .where(and(eq(adjustments.projectId, session.projectId), eq(adjustments.paymentId, paymentId)))
          .orderBy(asc(adjustments.createdAt)),
      ])
    : [[], []];

  // Bitácora del intento, del pago, de su saldo a favor, de sus alertas y de sus ajustes.
  const related = new Set<string>([record.id, ...linked.map((a) => a.id)]);
  if (paymentId) related.add(paymentId);
  const credits = paymentId
    ? await db
        .select({ id: lotCredits.id })
        .from(lotCredits)
        .where(and(eq(lotCredits.projectId, session.projectId), eq(lotCredits.paymentId, paymentId)))
    : [];
  const alerts = await db
    .select({ id: paymentAlerts.id })
    .from(paymentAlerts)
    .where(and(eq(paymentAlerts.projectId, session.projectId), eq(paymentAlerts.providerTransactionId, record.transactionId)));
  for (const row of [...credits, ...alerts]) related.add(row.id);

  const audit = await db
    .select({
      id: auditLog.id,
      action: auditLog.action,
      actorType: auditLog.actorType,
      createdAt: auditLog.createdAt,
      before: auditLog.before,
      after: auditLog.after,
    })
    .from(auditLog)
    .where(and(eq(auditLog.projectId, session.projectId), inArray(auditLog.entityId, [...related])))
    .orderBy(asc(auditLog.createdAt));

  return { record, allocations, adjustments: linked, audit };
}

/** `4-12`: manzana y lote guardados en el comprobante al emitirlo. */
const receiptLotLabel = (r: { blockNumber: string | null; lotNumber: string | null }): string | null =>
  r.blockNumber === null || r.lotNumber === null ? null : `${r.blockNumber}-${r.lotNumber}`;

export type ExportLine = {
  record: PaymentRecord;
  /** Imputación por cuota; vacía si el pago no imputó a cuotas o no se aplicó. */
  allocations: AllocationRow[];
  /** Manzana y lote del comprobante (`4-12`), o null si no tiene. */
  receiptLot: string | null;
};

export type ExportAdjustment = AdjustmentRow & {
  /** Manzana y lote actuales del lote. */
  blockNumber: string;
  lotNumber: string;
  /** Referencia y comprobante del pago revertido, si es una reversión. */
  reference: string | null;
  receiptNumber: number | null;
  /** Manzana y lote del comprobante revertido (`4-12`), o null. */
  receiptLot: string | null;
};

/**
 * Una decisión sobre un saldo a favor (no es un pago recibido): aplicación a
 * cuotas (con su mora y capital por cuota), devolución hecha por fuera o anulación.
 */
export type ExportCreditMovement = {
  id: string;
  kind: "application" | "refund" | "cancellation";
  amount: number;
  createdAt: Date;
  blockNumber: string;
  lotNumber: string;
  /** Solo en aplicaciones: mora y capital por cuota. */
  applications: AllocationRow[];
  refundMethod: "bank_transfer" | "other" | null;
  refundedOn: string | null;
  refundReference: string | null;
  /** En una anulación: el movimiento que anula y su tipo. */
  cancelledMovementId: string | null;
  cancelledKind: "application" | "refund" | "cancellation" | null;
};

export type PaymentsExport = { lines: ExportLine[]; adjustments: ExportAdjustment[]; creditMovements: ExportCreditMovement[] };

/**
 * Datos de la exportación contable del filtro: todos los pagos (no solo una
 * página) con su imputación por cuota, y los ajustes y anulaciones del periodo.
 * Solo superadmin, admin y contador. Registra la exportación en `audit_log`.
 * Sin cédulas ni teléfonos: solo el nombre del residente.
 */
export async function exportPaymentRecords(
  db: Db,
  session: ProjectSession,
  filters: Omit<PaymentFilters, "page">,
): Promise<PaymentsExport> {
  assertRole(session, EXPORT_ROLES);
  const r = recordsQuery(db, session.projectId);
  const records = (await db.select().from(r).where(whereRecords(r, filters)).orderBy(asc(r.date), asc(r.reference))).map(
    toRecord,
  );
  if (records.length > 50_000) throw new UserError("El periodo tiene demasiados pagos: acota las fechas.");

  const paymentIds = records.flatMap((rec) => (rec.paymentId ? [rec.paymentId] : []));
  const allocations = paymentIds.length
    ? await db
        .select({
          paymentId: paymentAllocations.paymentId,
          feeId: fees.id,
          period: fees.period,
          kind: fees.kind,
          interest: paymentAllocations.interest,
          capital: paymentAllocations.capital,
        })
        .from(paymentAllocations)
        .innerJoin(fees, and(eq(fees.projectId, paymentAllocations.projectId), eq(fees.id, paymentAllocations.feeId)))
        .where(and(eq(paymentAllocations.projectId, session.projectId), inArray(paymentAllocations.paymentId, paymentIds)))
        .orderBy(asc(fees.period), asc(fees.kind))
    : [];
  const receiptLots = new Map(
    (paymentIds.length
      ? await db
          .select({ paymentId: receipts.paymentId, blockNumber: receipts.blockNumber, lotNumber: receipts.lotNumber })
          .from(receipts)
          .where(and(eq(receipts.projectId, session.projectId), inArray(receipts.paymentId, paymentIds)))
      : []
    ).map((r) => [r.paymentId, receiptLotLabel(r)]),
  );

  const adjustmentConditions: SQL[] = [eq(adjustments.projectId, session.projectId)];
  if (filters.from) adjustmentConditions.push(sql`${bogotaDay(sql`${adjustments.createdAt}`)} >= ${sqlDate(filters.from)}`);
  if (filters.to) adjustmentConditions.push(sql`${bogotaDay(sql`${adjustments.createdAt}`)} <= ${sqlDate(filters.to)}`);
  if (filters.block) adjustmentConditions.push(eq(lots.blockNumber, filters.block));
  if (filters.q) {
    const match = or(
      eq(lots.lotNumber, filters.q),
      sql`concat(${lots.blockNumber}, '-', ${lots.lotNumber}) = ${filters.q}`,
      sql`upper(${paymentIntents.reference}) like ${`%${filters.q.replace(/[\\%_]/g, "\\$&")}%`}`,
    );
    if (match) adjustmentConditions.push(match);
  }
  const adjustmentRows = await db
    .select({
      id: adjustments.id,
      kind: adjustments.kind,
      amount: adjustments.amount,
      reason: adjustments.reason,
      reversedInterest: adjustments.reversedInterest,
      reversedCapital: adjustments.reversedCapital,
      reversedCredit: adjustments.reversedCredit,
      reversedReservation: adjustments.reversedReservation,
      createdAt: adjustments.createdAt,
      blockNumber: lots.blockNumber,
      lotNumber: lots.lotNumber,
      reference: paymentIntents.reference,
      receiptNumber: receipts.number,
      receiptBlockNumber: receipts.blockNumber,
      receiptLotNumber: receipts.lotNumber,
    })
    .from(adjustments)
    .innerJoin(lots, and(eq(lots.projectId, adjustments.projectId), eq(lots.id, adjustments.lotId)))
    .leftJoin(payments, and(eq(payments.projectId, adjustments.projectId), eq(payments.id, adjustments.paymentId)))
    .leftJoin(paymentIntents, and(eq(paymentIntents.projectId, payments.projectId), eq(paymentIntents.id, payments.intentId)))
    .leftJoin(receipts, and(eq(receipts.projectId, payments.projectId), eq(receipts.paymentId, payments.id)))
    .where(and(...adjustmentConditions))
    .orderBy(asc(adjustments.createdAt));

  const creditMovements = await exportCreditMovements(db, session.projectId, filters);

  await recordAudit(db, session, {
    projectId: session.projectId,
    action: "payments.exported",
    entityType: "project",
    entityId: session.projectId,
    after: {
      filters: auditedFilters(filters),
      payments: records.length,
      adjustments: adjustmentRows.length,
      creditMovements: creditMovements.length,
    },
  });

  return {
    lines: records.map((record) => ({
      record,
      allocations: allocations
        .filter((a) => a.paymentId === record.paymentId)
        .map((a) => ({ feeId: a.feeId, period: a.period, kind: a.kind, interest: a.interest, capital: a.capital })),
      receiptLot: (record.paymentId && receiptLots.get(record.paymentId)) ?? null,
    })),
    adjustments: adjustmentRows.map(({ receiptBlockNumber, receiptLotNumber, ...a }) => ({
      ...a,
      receiptLot: receiptLotLabel({ blockNumber: receiptBlockNumber, lotNumber: receiptLotNumber }),
    })),
    creditMovements,
  };
}

/**
 * Movimientos de saldo a favor del proyecto en el periodo, por la fecha del
 * movimiento (día de Bogotá), con el mismo filtro de fechas, manzana y lote que
 * los ajustes. La referencia del pago no aplica: un movimiento no es un pago.
 */
async function exportCreditMovements(
  db: Db,
  projectId: string,
  filters: Omit<PaymentFilters, "page">,
): Promise<ExportCreditMovement[]> {
  const conditions: SQL[] = [eq(lotCreditMovements.projectId, projectId)];
  if (filters.from) conditions.push(sql`${bogotaDay(sql`${lotCreditMovements.createdAt}`)} >= ${sqlDate(filters.from)}`);
  if (filters.to) conditions.push(sql`${bogotaDay(sql`${lotCreditMovements.createdAt}`)} <= ${sqlDate(filters.to)}`);
  if (filters.block) conditions.push(eq(lots.blockNumber, filters.block));
  if (filters.q) {
    const match = or(eq(lots.lotNumber, filters.q), sql`concat(${lots.blockNumber}, '-', ${lots.lotNumber}) = ${filters.q}`);
    if (match) conditions.push(match);
  }
  const movements = await db
    .select({
      id: lotCreditMovements.id,
      kind: lotCreditMovements.kind,
      amount: lotCreditMovements.amount,
      createdAt: lotCreditMovements.createdAt,
      blockNumber: lots.blockNumber,
      lotNumber: lots.lotNumber,
      refundMethod: lotCreditMovements.refundMethod,
      refundedOn: lotCreditMovements.refundedOn,
      refundReference: lotCreditMovements.refundReference,
      cancelledMovementId: lotCreditMovements.cancelledMovementId,
      cancelledKind: sql<ExportCreditMovement["cancelledKind"]>`(select cancelled.kind from ${lotCreditMovements} as cancelled
        where cancelled.project_id = ${lotCreditMovements.projectId} and cancelled.id = ${lotCreditMovements.cancelledMovementId})`,
    })
    .from(lotCreditMovements)
    .innerJoin(lots, and(eq(lots.projectId, lotCreditMovements.projectId), eq(lots.id, lotCreditMovements.lotId)))
    .where(and(...conditions))
    .orderBy(asc(lotCreditMovements.createdAt), sql`${lotCreditMovements.kind} = 'cancellation'`, asc(lotCreditMovements.id));
  if (movements.length > 50_000) throw new UserError("El periodo tiene demasiados movimientos: acota las fechas.");

  const applicationIds = movements.filter((m) => m.kind === "application").map((m) => m.id);
  const applications = applicationIds.length
    ? await db
        .select({
          movementId: lotCreditApplications.movementId,
          feeId: fees.id,
          period: fees.period,
          kind: fees.kind,
          interest: lotCreditApplications.interest,
          capital: lotCreditApplications.capital,
        })
        .from(lotCreditApplications)
        .innerJoin(fees, and(eq(fees.projectId, lotCreditApplications.projectId), eq(fees.id, lotCreditApplications.feeId)))
        .where(and(eq(lotCreditApplications.projectId, projectId), inArray(lotCreditApplications.movementId, applicationIds)))
        .orderBy(asc(fees.period), asc(fees.kind))
    : [];
  return movements.map((m) => ({
    ...m,
    cancelledKind: m.cancelledKind ?? null,
    applications: applications
      .filter((a) => a.movementId === m.id)
      .map((a) => ({ feeId: a.feeId, period: a.period, kind: a.kind, interest: a.interest, capital: a.capital })),
  }));
}

/** Filtros para la bitácora, sin la página. */
function auditedFilters(filters: Omit<PaymentFilters, "page">): Record<string, string> {
  const keys = ["from", "to", "status", "block", "q"] as const;
  return Object.fromEntries(keys.flatMap((k) => (filters[k] === undefined ? [] : [[k, filters[k]]])));
}

export type LotPaymentHistoryRow = Pick<
  PaymentRecord,
  "id" | "date" | "reference" | "amount" | "receiptNumber" | "status" | "reversalReason" | "zoneName"
>;

/** Historial de pagos del lote de la sesión del residente (de cualquier residente del lote). */
export async function listLotPaymentHistory(db: Db, session: ResidentSession): Promise<LotPaymentHistoryRow[]> {
  assertRole(session, ["residente"]);
  const r = recordsQuery(db, session.projectId);
  const rows = await db
    .select()
    .from(r)
    .where(and(whereRecords(r, { q: "" }, session.lotId), sql`${r.status} <> 'declined'`))
    .orderBy(desc(r.date))
    .limit(200);
  return rows.map(toRecord).map(({ id, date, reference, amount, receiptNumber, status, reversalReason, zoneName }) => ({
    id,
    date,
    reference,
    amount,
    receiptNumber,
    status,
    reversalReason,
    zoneName,
  }));
}

/**
 * Comprobante de un pago aplicado (o anulado después: se muestra como tal).
 * Sin cédula ni nombre del residente: basta el lote.
 */
export type ReceiptData = {
  /** Id del intento, como en el panel y el portal. */
  id: string;
  number: number;
  /** Fecha del pago (la que informó la pasarela). */
  paidAt: Date;
  issuedAt: Date;
  projectName: string;
  projectNit: string;
  /** Manzana y lote guardados al emitir el comprobante. */
  blockNumber: string;
  lotNumber: string;
  amount: number;
  paymentMethod: string | null;
  transactionId: string;
  reference: string;
  status: "applied" | "reversed";
  reversalReason: string | null;
  allocations: AllocationRow[];
  /** Saldo a favor que generó el pago. */
  credit: number;
  /** Pago de una reserva: su zona y horario (concepto «Reserva»); null en los de cuotas. */
  reservation: { zoneName: string; start: Date; end: Date; amount: number } | null;
};

async function loadReceipt(db: Db, projectId: string, intentId: string, lotId?: string): Promise<ReceiptData | null> {
  if (!/^[0-9a-f-]{36}$/i.test(intentId)) return null;
  const r = recordsQuery(db, projectId);
  const conditions: SQL[] = [eq(r.id, intentId), sql`${r.receiptNumber} is not null`];
  if (lotId) conditions.push(eq(r.lotId, lotId));
  const [raw] = await db.select().from(r).where(and(...conditions));
  if (!raw) return null;
  const record = toRecord(raw);
  if (!record.paymentId || record.receiptNumber === null || (record.status !== "applied" && record.status !== "reversed")) {
    return null;
  }
  const [[receipt], [project], allocations] = await Promise.all([
    db
      .select({ issuedAt: receipts.issuedAt, blockNumber: receipts.blockNumber, lotNumber: receipts.lotNumber })
      .from(receipts)
      .where(and(eq(receipts.projectId, projectId), eq(receipts.paymentId, record.paymentId))),
    db.select({ name: projects.name, nit: projects.nit }).from(projects).where(eq(projects.id, projectId)),
    db
      .select({
        feeId: fees.id,
        period: fees.period,
        kind: fees.kind,
        interest: paymentAllocations.interest,
        capital: paymentAllocations.capital,
      })
      .from(paymentAllocations)
      .innerJoin(fees, and(eq(fees.projectId, paymentAllocations.projectId), eq(fees.id, paymentAllocations.feeId)))
      .where(and(eq(paymentAllocations.projectId, projectId), eq(paymentAllocations.paymentId, record.paymentId)))
      .orderBy(asc(fees.period), asc(fees.kind), asc(fees.id)),
  ]);
  if (!receipt || !project) return null;
  const [reserved] =
    record.reservation > 0
      ? await db
          .select({ zoneName: reservationZones.name, start: reservations.startsAt, end: reservations.endsAt })
          .from(paymentIntents)
          .innerJoin(reservations, and(eq(reservations.projectId, paymentIntents.projectId), eq(reservations.id, paymentIntents.reservationId)))
          .innerJoin(reservationZones, and(eq(reservationZones.projectId, reservations.projectId), eq(reservationZones.id, reservations.zoneId)))
          .where(and(eq(paymentIntents.projectId, projectId), eq(paymentIntents.id, record.id)))
      : [];
  return {
    id: record.id,
    number: record.receiptNumber,
    paidAt: record.date,
    issuedAt: receipt.issuedAt,
    projectName: project.name,
    projectNit: project.nit,
    // Los de su emisión, no los actuales del lote.
    blockNumber: receipt.blockNumber,
    lotNumber: receipt.lotNumber,
    amount: record.amount,
    paymentMethod: record.paymentMethod,
    transactionId: record.transactionId,
    reference: record.reference,
    status: record.status,
    reversalReason: record.reversalReason,
    allocations,
    credit: record.credit,
    reservation: reserved ? { ...reserved, amount: record.reservation } : null,
  };
}

/** Comprobante para la administración: cualquier rol del panel, solo del proyecto de la sesión. */
export async function getStaffReceipt(db: Db, session: ProjectSession, intentId: string): Promise<ReceiptData | null> {
  assertRole(session, STAFF_ROLES);
  return loadReceipt(db, session.projectId, intentId);
}

/** Comprobante para el residente: solo los pagos del lote de su sesión. */
export async function getResidentReceipt(db: Db, session: ResidentSession, intentId: string): Promise<ReceiptData | null> {
  assertRole(session, ["residente"]);
  return loadReceipt(db, session.projectId, intentId, session.lotId);
}

export type LotPayment = PaymentRecord & { allocations: AllocationRow[] };

/**
 * Pagos aplicados o anulados de un lote, con su imputación por cuota, del más
 * reciente al más antiguo. Sin control de acceso: quien la llame debe haber
 * verificado la sesión y que el lote sea de su proyecto.
 */
export async function lotPaymentsWithAllocations(db: Db, projectId: string, lotId: string): Promise<LotPayment[]> {
  const r = recordsQuery(db, projectId);
  const records = (
    await db
      .select()
      .from(r)
      .where(and(whereRecords(r, { q: "" }, lotId), sql`${r.paymentId} is not null`))
      .orderBy(desc(r.date))
  ).map(toRecord);
  const paymentIds = records.flatMap((rec) => (rec.paymentId ? [rec.paymentId] : []));
  const allocations = paymentIds.length
    ? await db
        .select({
          paymentId: paymentAllocations.paymentId,
          feeId: fees.id,
          period: fees.period,
          kind: fees.kind,
          interest: paymentAllocations.interest,
          capital: paymentAllocations.capital,
        })
        .from(paymentAllocations)
        .innerJoin(fees, and(eq(fees.projectId, paymentAllocations.projectId), eq(fees.id, paymentAllocations.feeId)))
        .where(and(eq(paymentAllocations.projectId, projectId), inArray(paymentAllocations.paymentId, paymentIds)))
        .orderBy(asc(fees.period), asc(fees.kind), asc(fees.id))
    : [];
  return records.map((record) => ({
    ...record,
    allocations: allocations
      .filter((a) => a.paymentId === record.paymentId)
      .map((a) => ({ feeId: a.feeId, period: a.period, kind: a.kind, interest: a.interest, capital: a.capital })),
  }));
}
