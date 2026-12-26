import "server-only";

import { and, asc, eq } from "drizzle-orm";

import type { AdjustmentKind } from "@/config/adjustments";
import type { FeeKind } from "@/config/fees";
import type { LotStatus } from "@/config/lots";
import { EXPORT_ROLES, STAFF_ROLES } from "@/config/roles";
import { lotResidents, lots, residents } from "@/db/schema";
import { toBogotaDay, todayInBogota } from "@/lib/dates";
import { periodDays, type StatementPeriod } from "@/lib/validation/account-statement";

import { type AuditActor, recordAudit } from "./audit";
import type { ResidentSession } from "./auth/resident-session";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { loadLotAdjustments } from "./lot-account";
import { listLotCredits } from "./lot-credits";
import { isFeeVisible } from "./payments/fee-visibility";
import {
  alertMissingParameter,
  BALANCE_UNAVAILABLE,
  BalanceUnavailableError,
  computeLotBalance,
  loadLotLedger,
  type LotBalance,
  toResidentBalance,
} from "./payments/lot-fees";
import { lotPaymentsWithAllocations } from "./payments/records";
import { assertRole } from "./session";

/**
 * Estado de cuenta de un lote (sección «Estado de cuenta»). Solo lectura: todo
 * sale de `computeLotBalance` (`lotStatement`) y `toResidentBalance`, sin
 * cálculos de dinero propios. Sin cédulas, teléfonos ni correos, y sin el
 * nombre de quien hizo cada pago.
 */

export type StatementFee = {
  feeId: string;
  period: string;
  kind: FeeKind;
  /** Valor de la cuota. */
  amount: number;
  /** Suma de los ajustes que la corrigen. */
  adjustments: number;
  /** Mora causada a la fecha de corte. */
  accruedInterest: number;
  /** Capital y mora pagados (pagos y saldo a favor aplicado, menos lo devuelto). */
  paid: number;
  /** Capital pendiente a la fecha de corte. */
  pendingCapital: number;
  /** Mora pendiente a la fecha de corte. */
  pendingInterest: number;
  /** Lo aplicado de saldo a favor a esta cuota (solo si aún debe algo). */
  creditApplied: number;
  /** Nota de la extraordinaria. */
  note: string | null;
  /** Motivo de la multa. */
  reason: string | null;
  /** Anterior al periodo: se incluye porque aún debe algo. */
  beforePeriod: boolean;
};

export type StatementPayment = {
  id: string;
  date: Date;
  reference: string;
  receiptNumber: number | null;
  amount: number;
  /** Anulado: se muestra, pero no suma. */
  status: "applied" | "reversed";
  reversalReason: string | null;
  /** Saldo a favor que dejó. */
  credit: number;
};

/** Pago de una reserva de zona común: apartado propio, no cambia los saldos de las cuotas. */
export type StatementReservationPayment = {
  id: string;
  date: Date;
  reference: string;
  receiptNumber: number | null;
  amount: number;
  zoneName: string;
  /** Anulado: se muestra, pero no suma. */
  status: "applied" | "reversed";
  reversalReason: string | null;
};

export type StatementAdjustment = {
  id: string;
  date: Date;
  kind: AdjustmentKind;
  amount: number;
  reason: string;
  fee: { period: string; kind: FeeKind } | null;
  paymentReference: string | null;
};

export type StatementCreditMovement = {
  id: string;
  date: Date;
  kind: "application" | "refund" | "cancellation";
  amount: number;
  cancelled: boolean;
};

export type StatementCredit = {
  id: string;
  date: string;
  origin: { kind: "payment"; reference: string | null } | { kind: "adjustment"; reason: string | null };
  amount: number;
  applied: number;
  refunded: number;
  available: number;
  /** Movimientos (aplicaciones, devoluciones, anulaciones) dentro del periodo. */
  movements: StatementCreditMovement[];
};

export type AccountStatement = {
  projectName: string;
  lot: { id: string; blockNumber: string; lotNumber: string; status: LotStatus };
  /** Panel: residentes actuales del lote. Portal: el residente de la sesión. Solo nombres. */
  residentNames: string[];
  /** Fecha de corte (hoy en Bogotá). */
  asOf: string;
  period: StatementPeriod;
  /** Siempre a la fecha de corte, sin importar el periodo. `total` es el de `toResidentBalance`. */
  summary: { capital: number; interest: number; total: number; credit: number };
  /** Cuotas y multas del periodo, más las anteriores que aún deben algo. */
  fees: StatementFee[];
  /** Ya generadas y aún no se cobran: no suman al total. */
  upcoming: StatementFee[];
  payments: StatementPayment[];
  /** Pagos aplicados del periodo (los anulados no suman). Sin los de reservas. */
  paymentsTotal: number;
  /** «Pagos de reservas»: aparte, no son pagos de cuotas. */
  reservationPayments: StatementReservationPayment[];
  /** Pagos de reservas aplicados del periodo (los anulados no suman). */
  reservationPaymentsTotal: number;
  adjustments: StatementAdjustment[];
  credits: StatementCredit[];
};

export type AccountStatementResult = { ok: true; statement: AccountStatement } | { ok: false; missingParameter: string };

type Scope = { projectId: string; lotId: string };
type Header = Pick<AccountStatement, "projectName" | "lot" | "residentNames">;

const inPeriod = (day: string, range: { fromDay: string; toDay: string }) => day >= range.fromDay && day <= range.toDay;

/**
 * Construye el estado de cuenta a `asOf`. Sin control de acceso: quien la llame
 * debe haber verificado la sesión y que el lote sea de su proyecto.
 */
async function buildAccountStatement(
  db: Db,
  scope: Scope,
  header: Header,
  period: StatementPeriod,
  asOf: string,
): Promise<AccountStatementResult> {
  let balance: LotBalance;
  try {
    balance = await computeLotBalance(db, scope, asOf);
  } catch (error) {
    if (error instanceof BalanceUnavailableError) return { ok: false, missingParameter: error.reason };
    throw error;
  }
  const [ledger, payments, credits] = await Promise.all([
    loadLotLedger(db, scope),
    lotPaymentsWithAllocations(db, scope.projectId, scope.lotId),
    listLotCredits(db, scope),
  ]);
  const adjustments = await loadLotAdjustments(db, scope, payments);

  const range = periodDays(period);
  const due = toResidentBalance(balance);
  const dueById = new Map(due.fees.map((f) => [f.feeId, f]));
  const owingById = new Map(balance.fees.map((f) => [f.feeId, f]));
  const totalsById = new Map(balance.feeTotals.map((t) => [t.feeId, t]));

  const toStatementFee = (fee: (typeof ledger)[number]): StatementFee => {
    const totals = totalsById.get(fee.id);
    if (!totals) throw new Error(`La cuota ${fee.id} no tiene totales.`);
    const owing = owingById.get(fee.id);
    return {
      feeId: fee.id,
      period: fee.period,
      kind: fee.kind,
      amount: fee.amount,
      adjustments: fee.adjustments,
      accruedInterest: totals.accruedInterest,
      paid: totals.paidCapital + totals.paidInterest,
      pendingCapital: owing?.capital ?? 0,
      pendingInterest: owing?.interest ?? 0,
      creditApplied: owing?.creditApplied ?? 0,
      note: fee.note ?? null,
      reason: fee.reason ?? null,
      beforePeriod: fee.period.slice(0, 7) < period.from,
    };
  };

  // Lo que se debe y aún no se cobra (fuera de la ventana de visibilidad) va aparte.
  const isUpcoming = (feeId: string) => {
    const owing = owingById.get(feeId);
    return owing !== undefined && !isFeeVisible(owing.dueDate, asOf, balance.visibilityDays);
  };
  const feesInStatement = ledger.filter((fee) => {
    if (isUpcoming(fee.id)) return false;
    // Lo que se debe hoy siempre está, para que el detalle explique el total.
    if (dueById.has(fee.id)) return true;
    const month = fee.period.slice(0, 7);
    return month >= period.from && month <= period.to;
  });

  const inRange = payments.filter((p) => inPeriod(toBogotaDay(p.date), range));
  const reservationPayments = inRange
    .filter((p) => p.reservation > 0)
    .map(
      (p): StatementReservationPayment => ({
        id: p.id,
        date: p.date,
        reference: p.reference,
        receiptNumber: p.receiptNumber,
        amount: p.amount,
        zoneName: p.zoneName ?? "Zona común",
        status: p.status === "reversed" ? "reversed" : "applied",
        reversalReason: p.reversalReason,
      }),
    );
  const reservationReferences = new Set(payments.filter((p) => p.reservation > 0).map((p) => p.reference));
  const statementPayments = inRange
    .filter((p) => p.reservation === 0)
    .map(
      (p): StatementPayment => ({
        id: p.id,
        date: p.date,
        reference: p.reference,
        receiptNumber: p.receiptNumber,
        amount: p.amount,
        status: p.status === "reversed" ? "reversed" : "applied",
        reversalReason: p.reversalReason,
        credit: p.credit,
      }),
    );

  const creditBalances = new Map(balance.credits.map((c) => [c.creditId, c]));
  const statementCredits = credits.flatMap((credit): StatementCredit[] => {
    // Solo los vigentes: uno de un pago anulado ya no cuenta.
    const current = creditBalances.get(credit.id);
    if (!current) return [];
    const movements = credit.movements
      .filter((m) => inPeriod(toBogotaDay(m.createdAt), range))
      .map((m) => ({ id: m.id, date: m.createdAt, kind: m.kind, amount: m.amount, cancelled: m.cancelledBy !== null }));
    if (!inPeriod(current.date, range) && current.available === 0 && movements.length === 0) return [];
    return [
      {
        id: credit.id,
        date: current.date,
        origin:
          credit.origin.kind === "payment"
            ? { kind: "payment", reference: credit.origin.reference }
            : { kind: "adjustment", reason: credit.origin.reason },
        amount: current.amount,
        applied: current.applied,
        refunded: current.paidOut,
        available: current.available,
        movements,
      },
    ];
  });

  return {
    ok: true,
    statement: {
      ...header,
      asOf,
      period,
      summary: { capital: due.capital, interest: due.interest, total: due.total, credit: due.credit },
      fees: feesInStatement.map(toStatementFee),
      upcoming: ledger.filter((fee) => isUpcoming(fee.id)).map(toStatementFee),
      payments: statementPayments,
      paymentsTotal: statementPayments.filter((p) => p.status === "applied").reduce((total, p) => total + p.amount, 0),
      reservationPayments,
      reservationPaymentsTotal: reservationPayments.filter((p) => p.status === "applied").reduce((total, p) => total + p.amount, 0),
      adjustments: adjustments
        // La anulación del pago de una reserva se ve en «Pagos de reservas»: no es un ajuste de las cuotas.
        .filter((a) => inPeriod(toBogotaDay(a.createdAt), range) && !(a.paymentReference && reservationReferences.has(a.paymentReference)))
        .map((a) => ({
          id: a.id,
          date: a.createdAt,
          kind: a.kind,
          amount: a.amount,
          reason: a.reason,
          fee: a.fee ? { period: a.fee.period, kind: a.fee.kind } : null,
          paymentReference: a.paymentReference,
        })),
      credits: statementCredits,
    },
  };
}

async function findLot(db: Db, scope: Scope) {
  const [lot] = await db
    .select({ id: lots.id, blockNumber: lots.blockNumber, lotNumber: lots.lotNumber, status: lots.status })
    .from(lots)
    .where(and(eq(lots.projectId, scope.projectId), eq(lots.id, scope.lotId)));
  return lot ?? null;
}

const LOT_ID = /^[0-9a-f-]{36}$/i;

/**
 * Panel: estado de cuenta de un lote del proyecto de la sesión. Null si el lote
 * no es de ese proyecto. Lectura para todos los roles del panel.
 */
export async function getStaffAccountStatement(
  db: Db,
  session: ProjectSession,
  lotId: string,
  period: StatementPeriod,
  asOf: string = todayInBogota(),
): Promise<AccountStatementResult | null> {
  assertRole(session, STAFF_ROLES);
  if (!LOT_ID.test(lotId)) return null;
  const scope = { projectId: session.projectId, lotId };
  const lot = await findLot(db, scope);
  if (!lot) return null;
  const names = await db
    .select({ name: residents.fullName })
    .from(lotResidents)
    .innerJoin(residents, and(eq(residents.projectId, lotResidents.projectId), eq(residents.id, lotResidents.residentId)))
    .where(and(eq(lotResidents.projectId, scope.projectId), eq(lotResidents.lotId, lotId)))
    .orderBy(asc(residents.fullName));
  return buildAccountStatement(
    db,
    scope,
    { projectName: session.projectName, lot, residentNames: names.map((r) => r.name) },
    period,
    asOf,
  );
}

export type ResidentStatementResult = { ok: true; statement: AccountStatement } | { ok: false; message: string };

/**
 * Portal: estado de cuenta del lote de la sesión. Proyecto y lote salen siempre
 * de la sesión. Si falta un parámetro de mora, el residente ve el mensaje
 * genérico y la administración recibe la alerta.
 */
export async function getResidentAccountStatement(
  db: Db,
  session: ResidentSession,
  period: StatementPeriod,
  asOf: string = todayInBogota(),
): Promise<ResidentStatementResult> {
  assertRole(session, ["residente"]);
  const scope = { projectId: session.projectId, lotId: session.lotId };
  const lot = await findLot(db, scope);
  if (!lot) throw new Error("El lote de la sesión no existe.");
  const result = await buildAccountStatement(
    db,
    scope,
    { projectName: session.projectName, lot, residentNames: [session.userName] },
    period,
    asOf,
  );
  if (result.ok) return result;
  await alertMissingParameter(db, scope, result.missingParameter);
  return { ok: false, message: BALANCE_UNAVAILABLE };
}

/** Descarga del PDF: no se encontró el lote o falta un parámetro de mora. */
export class StatementUnavailableError extends Error {
  constructor(
    message: string,
    readonly status: 404 | 409,
  ) {
    super(message);
    this.name = "StatementUnavailableError";
  }
}

async function recordDownload(db: Db, actor: AuditActor, statement: AccountStatement, projectId: string) {
  // Sin datos personales: solo el lote, el periodo y la fecha de corte.
  await recordAudit(db, actor, {
    projectId,
    action: "account_statement.downloaded",
    entityType: "lot",
    entityId: statement.lot.id,
    after: { from: statement.period.from, to: statement.period.to, asOf: statement.asOf },
  });
}

/** Panel: estado de cuenta para el PDF. Solo los roles que exportan; queda en `audit_log`. */
export async function staffStatementForDownload(
  db: Db,
  session: ProjectSession,
  lotId: string,
  period: StatementPeriod,
  asOf: string = todayInBogota(),
): Promise<AccountStatement> {
  assertRole(session, EXPORT_ROLES);
  const result = await getStaffAccountStatement(db, session, lotId, period, asOf);
  if (!result) throw new StatementUnavailableError("El lote no existe.", 404);
  if (!result.ok) throw new StatementUnavailableError(`No se puede generar el estado de cuenta: ${result.missingParameter}`, 409);
  await recordDownload(db, { authUserId: session.authUserId }, result.statement, session.projectId);
  return result.statement;
}

/** Portal: estado de cuenta del lote de la sesión para el PDF; queda en `audit_log`. */
export async function residentStatementForDownload(
  db: Db,
  session: ResidentSession,
  period: StatementPeriod,
  asOf: string = todayInBogota(),
): Promise<AccountStatement> {
  const result = await getResidentAccountStatement(db, session, period, asOf);
  if (!result.ok) throw new StatementUnavailableError(result.message, 409);
  await recordDownload(db, { role: "residente", residentId: session.residentId }, result.statement, session.projectId);
  return result.statement;
}
