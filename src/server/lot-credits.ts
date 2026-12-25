import "server-only";

import { and, asc, eq, sql } from "drizzle-orm";

import type { FeeKind } from "@/config/fees";
import { WRITE_ROLES } from "@/config/roles";
import {
  adjustments,
  fees,
  ibcRates,
  lotCreditApplications,
  lotCreditMovements,
  lotCreditRateUsages,
  lotCredits,
  lots,
  paymentIntents,
  payments,
  projects,
  users,
} from "@/db/schema";
import { formatDay, toBogotaDay } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import type {
  CreditApplicationInput,
  CreditApplicationPreviewInput,
  CreditCancellationInput,
  CreditRefundInput,
} from "@/lib/validation/lot-credits";

import { recordAudit } from "./audit";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { uniqueViolation, UserError } from "./errors";
import { enqueueRefundCreditNote, refundHasCreditNote } from "./invoicing/credit-notes";
import { applicationHasInvoice, enqueueApplicationInvoiceRequest, isRebateCredit } from "./invoicing/requests";
import { allocatePayment } from "./payments/allocation";
import { type FeeBalance, lotStatement } from "./payments/balance";
import { residentView } from "./payments/fee-visibility";
import { LateInterestConfigError, MissingIbcError, newRateUsage, type RateUsage } from "./payments/late-interest";
import { loadInterestTerms, loadLotCredits, loadLotLedger } from "./payments/lot-fees";
import { LATE_RATE_USAGE_MONTH } from "./payments/webhook";
import { assertRole } from "./session";
import { inTransaction } from "./transaction";

/**
 * Decisiones de la administración sobre los saldos a favor de un lote
 * (CLAUDE.md, "Reglas de dinero"): un saldo a favor nunca se aplica solo.
 * `superadmin` y `admin` lo aplican a cuotas o registran su devolución, por
 * todo o parte de lo disponible; y anulan, una sola vez y con motivo, una
 * aplicación o una devolución. Todo es inmutable (`lot_credit_movements`) y
 * queda en `audit_log`.
 *
 * Cada escritura bloquea el lote antes de leer, como `applyManualAdjustment`:
 * dos decisiones sobre el mismo lote (o una decisión y un pago) van una tras otra.
 */

type Scope = { projectId: string; lotId: string };

const LOT_NOT_FOUND = "El lote no existe en este proyecto.";
const CREDIT_NOT_FOUND = "El saldo a favor no existe en este lote.";
const REVERSED = "Wompi anuló el pago que originó este saldo a favor: ya no está disponible.";
const MISSING_PARAMETER =
  "Falta un parámetro de mora (IBC de un mes) para calcular lo que se debe hoy. Complétalo en Mora e intenta de nuevo.";

/** Cuánto baja una cuota al aplicar el saldo a favor. */
export type CreditApplicationLine = {
  feeId: string;
  period: string;
  kind: FeeKind;
  dueDate: string;
  interest: number;
  capital: number;
  /** Lo que se debe de la cuota hoy (mora + capital), antes y después. */
  owedBefore: number;
  owedAfter: number;
};

export type CreditApplicationPreview = {
  creditId: string;
  available: number;
  /** Lo pedido. */
  requested: number;
  /** Lo que de verdad se aplica (las cuotas pueden deber menos que lo pedido). */
  applied: number;
  /** Lo que sigue disponible después. */
  remaining: number;
  lines: CreditApplicationLine[];
};

export type CreditDecisionResult = { movementId: string; available: number };

/** Devolución registrada: con la solicitud de nota crédito si el saldo salió de un pago (null si no lleva nota). */
export type CreditRefundResult = CreditDecisionResult & { creditNoteRequestId: string | null };

async function lockLot(tx: Db, scope: Scope): Promise<void> {
  // Antes de cualquier lectura sin bloqueo: en REPEATABLE READ la instantánea se fija en la
  // primera, y debe incluir lo que dejó la decisión o el pago anterior del lote.
  const [lot] = await tx
    .select({ id: lots.id })
    .from(lots)
    .where(and(eq(lots.projectId, scope.projectId), eq(lots.id, scope.lotId)))
    .for("update");
  if (!lot) throw new UserError(LOT_NOT_FOUND);
}

async function lotExists(db: Db, scope: Scope): Promise<void> {
  const [lot] = await db
    .select({ id: lots.id })
    .from(lots)
    .where(and(eq(lots.projectId, scope.projectId), eq(lots.id, scope.lotId)));
  if (!lot) throw new UserError(LOT_NOT_FOUND);
}

/**
 * Lo que se aplicaría: con `allocatePayment` (primero la mora, luego el capital,
 * de la más antigua a la más nueva) sobre las cuotas que se deben hoy (las
 * mismas de `toResidentBalance`) y la siguiente ya generada.
 */
async function planApplication(
  db: Db,
  scope: Scope,
  input: Pick<CreditApplicationPreviewInput, "creditId" | "amount">,
  today: string,
  usage?: RateUsage,
): Promise<CreditApplicationPreview> {
  if (!(await creditInLot(db, scope, input.creditId))) throw new UserError(CREDIT_NOT_FOUND);
  const [ledger, credits, terms] = await Promise.all([
    loadLotLedger(db, scope),
    loadLotCredits(db, scope),
    loadInterestTerms(db, scope.projectId),
  ]);
  let statement;
  try {
    statement = lotStatement(ledger, today, usage ? { ...terms, usage } : terms, credits);
  } catch (error) {
    if (error instanceof MissingIbcError || error instanceof LateInterestConfigError) throw new UserError(MISSING_PARAMETER);
    throw error;
  }
  // Es del lote pero no está vigente: viene de un pago que Wompi anuló.
  const credit = statement.credits.find((c) => c.creditId === input.creditId);
  if (!credit) throw new UserError(REVERSED);
  if (credit.available === 0) throw new UserError("Este saldo a favor ya no tiene nada disponible.");
  if (input.amount > credit.available) {
    throw new UserError(`No puedes aplicar más de lo disponible: ${formatCOP(credit.available)}.`, "amount");
  }

  const due = residentView(statement.fees, today, terms.visibilityDays).fees;
  const next = statement.fees.find((f) => !due.includes(f) && f.capital > 0);
  const targets: FeeBalance[] = next ? [...due, next] : due;
  if (targets.length === 0) throw new UserError("El lote no tiene cuotas a las que aplicar el saldo a favor.");

  const allocation = allocatePayment(input.amount, targets);
  const lines = allocation.lines
    .filter((l) => l.interestPaid + l.capitalPaid > 0)
    .map((l): CreditApplicationLine => {
      const fee = targets.find((f) => f.feeId === l.feeId);
      const owedBefore = (fee?.interest ?? 0) + (fee?.capital ?? 0);
      return {
        feeId: l.feeId,
        period: l.period,
        kind: l.kind,
        dueDate: fee?.dueDate ?? l.period,
        interest: l.interestPaid,
        capital: l.capitalPaid,
        owedBefore,
        owedAfter: owedBefore - l.interestPaid - l.capitalPaid,
      };
    });
  return {
    creditId: credit.creditId,
    available: credit.available,
    requested: input.amount,
    applied: allocation.applied,
    remaining: credit.available - allocation.applied,
    lines,
  };
}

async function creditInLot(db: Db, scope: Scope, creditId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: lotCredits.id })
    .from(lotCredits)
    .where(and(eq(lotCredits.projectId, scope.projectId), eq(lotCredits.lotId, scope.lotId), eq(lotCredits.id, creditId)));
  return row !== undefined;
}

/** Vista previa de aplicar un saldo a favor: cuánto baja cada cuota. No registra nada. */
export async function previewCreditApplication(
  db: Db,
  session: ProjectSession,
  input: CreditApplicationPreviewInput,
  now: Date = new Date(),
): Promise<CreditApplicationPreview> {
  assertRole(session, WRITE_ROLES);
  const scope = { projectId: session.projectId, lotId: input.lotId };
  await lotExists(db, scope);
  return planApplication(db, scope, input, toBogotaDay(now));
}

const sameLines = (a: readonly CreditApplicationLine[], b: CreditApplicationInput["expected"]) =>
  a.length === b.length &&
  a.every((l, i) => l.feeId === b[i]?.feeId && l.interest === b[i]?.interest && l.capital === b[i]?.capital);

/**
 * Aplica un saldo a favor a las cuotas, ya confirmado con su vista previa.
 * Cuenta como pagado desde hoy; lo que no se aplica sigue disponible. Si lo que
 * se aplicaría ya no es lo que mostró la vista previa, no registra nada. Si el
 * saldo es de origen rebaja, deja en la misma transacción la solicitud de la
 * factura de lo aplicado (el de origen anticipo ya se facturó en su pago).
 */
export async function applyLotCredit(
  db: Db,
  session: ProjectSession,
  input: CreditApplicationInput,
  now: Date = new Date(),
): Promise<CreditApplicationPreview & { movementId: string; invoiceRequestId: string | null }> {
  assertRole(session, WRITE_ROLES);
  const scope = { projectId: session.projectId, lotId: input.lotId };
  return inTransaction(db, async (tx) => {
    // Mismos bloqueos y en el mismo orden que `planApprovedPayment`: el proyecto (una
    // corrección de los días espera), el lote y, compartidos, los IBC. MariaDB no
    // admite `for share` (lo que genera Drizzle): `lock in share mode`.
    await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, scope.projectId)).for("update");
    await lockLot(tx, scope);
    await tx.execute(sql`select ${ibcRates.month} from ${ibcRates} lock in share mode`);
    const today = toBogotaDay(now);
    const usage = newRateUsage();
    const plan = await planApplication(tx, scope, input, today, usage);
    if (!sameLines(plan.lines, input.expected)) {
      throw new UserError("Lo que se debe cambió desde la vista previa. Revisa de nuevo cómo queda cada cuota.");
    }
    const movement = { id: crypto.randomUUID() };
    await tx.insert(lotCreditMovements).values({
      id: movement.id,
      ...scope,
      lotCreditId: plan.creditId,
      kind: "application",
      amount: plan.applied,
      createdBy: session.authUserId,
      createdAt: now,
    });
    await tx.insert(lotCreditApplications).values(
      plan.lines.map((l) => ({ ...scope, movementId: movement.id, feeId: l.feeId, interest: l.interest, capital: l.capital })),
    );
    // Factura de lo aplicado, solo si el saldo es de una rebaja: aquí solo la solicitud (se factura aparte).
    const invoiceRequestId = (await isRebateCredit(tx, scope, plan.creditId))
      ? await enqueueApplicationInvoiceRequest(tx, { ...scope, movementId: movement.id })
      : null;
    // Los IBC y los días con que se liquidó la mora quedan bloqueados, como tras un pago.
    const usages = [
      ...[...usage.ibcMonths].map((month) => ({ kind: "ibc" as const, month: `${month}-01` })),
      ...(usage.feeDays ? [{ kind: "fee_days" as const, month: LATE_RATE_USAGE_MONTH }] : []),
    ];
    if (usages.length > 0) {
      await tx.insert(lotCreditRateUsages).values(usages.map((u) => ({ ...u, ...scope, movementId: movement.id, usedUntil: today })));
    }
    await recordAudit(tx, session, {
      projectId: scope.projectId,
      action: "lot_credit.applied",
      entityType: "lot_credit",
      entityId: plan.creditId,
      before: { lotId: scope.lotId, available: plan.available, owed: plan.lines.map((l) => ({ feeId: l.feeId, owed: l.owedBefore })) },
      after: {
        lotId: scope.lotId,
        movementId: movement.id,
        requested: plan.requested,
        applied: plan.applied,
        available: plan.remaining,
        lines: plan.lines.map((l) => ({ feeId: l.feeId, period: l.period, interest: l.interest, capital: l.capital, owed: l.owedAfter })),
        ratesUsed: usages.map((u) => (u.kind === "ibc" ? `ibc:${u.month.slice(0, 7)}` : u.kind)),
        invoiceRequestId,
      },
    });
    return { ...plan, movementId: movement.id, invoiceRequestId };
  });
}

/**
 * Registra una devolución ya hecha por fuera de Kopro (no llama a Wompi ni
 * guarda números de cuenta). Si lo disponible cambió desde que se abrió el
 * formulario, no registra nada. Si el saldo salió de un pago, deja en la misma
 * transacción la solicitud de su nota crédito (el anticipo ya se facturó).
 */
export async function recordCreditRefund(
  db: Db,
  session: ProjectSession,
  input: CreditRefundInput,
  now: Date = new Date(),
): Promise<CreditRefundResult> {
  assertRole(session, WRITE_ROLES);
  const scope = { projectId: session.projectId, lotId: input.lotId };
  return inTransaction(db, async (tx) => {
    await lockLot(tx, scope);
    const credit = (await listLotCredits(tx, scope)).find((c) => c.id === input.creditId);
    if (!credit) throw new UserError(CREDIT_NOT_FOUND);
    if (credit.reversed) throw new UserError(REVERSED);
    if (credit.available !== input.expectedAvailable) {
      throw new UserError(`Lo disponible cambió: ahora es ${formatCOP(credit.available)}. Revisa la devolución de nuevo.`);
    }
    if (input.amount > credit.available) {
      throw new UserError(`No puedes devolver más de lo disponible: ${formatCOP(credit.available)}.`, "amount");
    }
    const today = toBogotaDay(now);
    const creditedOn = toBogotaDay(credit.creditedAt);
    if (input.refundedOn > today) throw new UserError("La fecha de la devolución no puede ser futura.", "refundedOn");
    if (input.refundedOn < creditedOn) {
      throw new UserError(`La devolución no puede ser anterior al saldo a favor (${formatDay(creditedOn)}).`, "refundedOn");
    }

    const movement = { id: crypto.randomUUID() };
    await tx.insert(lotCreditMovements).values({
      id: movement.id,
      ...scope,
      lotCreditId: credit.id,
      kind: "refund",
      amount: input.amount,
      refundedOn: input.refundedOn,
      refundMethod: input.method,
      refundReference: input.reference,
      note: input.note ?? null,
      createdBy: session.authUserId,
      createdAt: now,
    });
    // Nota crédito por lo devuelto, si el saldo salió de un pago (anticipo facturado): solo la solicitud.
    const creditNoteRequestId = await enqueueRefundCreditNote(tx, session, { lotId: scope.lotId, lotCreditId: credit.id, movementId: movement.id });
    const available = credit.available - input.amount;
    await recordAudit(tx, session, {
      projectId: scope.projectId,
      action: "lot_credit.refunded",
      entityType: "lot_credit",
      entityId: credit.id,
      before: { lotId: scope.lotId, available: credit.available },
      after: {
        lotId: scope.lotId,
        movementId: movement.id,
        amount: input.amount,
        available,
        refundedOn: input.refundedOn,
        method: input.method,
        reference: input.reference,
        creditNoteRequestId,
      },
    });
    return { movementId: movement.id, available, creditNoteRequestId };
  });
}

/**
 * Anula una aplicación o una devolución, una sola vez y con motivo: el importe
 * vuelve a estar disponible y, si era una aplicación, sus cuotas vuelven a deberlo.
 * Una devolución con nota crédito no se anula: la nota electrónica no se deshace.
 */
export async function cancelCreditMovement(
  db: Db,
  session: ProjectSession,
  input: CreditCancellationInput,
  now: Date = new Date(),
): Promise<CreditDecisionResult> {
  assertRole(session, WRITE_ROLES);
  const scope = { projectId: session.projectId, lotId: input.lotId };
  return inTransaction(db, async (tx) => {
    await lockLot(tx, scope);
    const credits = await listLotCredits(tx, scope);
    const credit = credits.find((c) => c.movements.some((m) => m.id === input.movementId));
    const target = credit?.movements.find((m) => m.id === input.movementId);
    if (!credit || !target) throw new UserError("El movimiento no existe en este lote.");
    if (target.kind === "cancellation") throw new UserError("Una anulación no se puede anular.");
    if (target.cancelledBy) throw new UserError("Este movimiento ya fue anulado.");
    if (credit.reversed) throw new UserError(REVERSED);
    if (target.kind === "refund" && (await refundHasCreditNote(tx, scope.projectId, target.id))) {
      throw new UserError("Esta devolución ya tiene su nota crédito electrónica: no se puede anular.");
    }
    if (target.kind === "application" && (await applicationHasInvoice(tx, scope.projectId, target.id))) {
      throw new UserError("Esta aplicación ya tiene su factura electrónica: no se puede anular.");
    }

    const movement = { id: crypto.randomUUID() };
    try {
      await tx.insert(lotCreditMovements).values({
        id: movement.id,
        ...scope,
        lotCreditId: credit.id,
        kind: "cancellation",
        amount: target.amount,
        note: input.reason,
        cancelledMovementId: target.id,
        createdBy: session.authUserId,
        createdAt: now,
      });
    } catch (error) {
      if (uniqueViolation(error) === "lot_credit_movements_cancelled_movement_id_unique") {
        throw new UserError("Este movimiento ya fue anulado.");
      }
      throw error;
    }
    const available = credit.available + target.amount;
    await recordAudit(tx, session, {
      projectId: scope.projectId,
      action: "lot_credit.movement_cancelled",
      entityType: "lot_credit",
      entityId: credit.id,
      before: { lotId: scope.lotId, available: credit.available, movementId: target.id, kind: target.kind, amount: target.amount },
      after: {
        lotId: scope.lotId,
        movementId: movement.id,
        cancelledMovementId: target.id,
        reason: input.reason,
        available,
        ...(target.kind === "application"
          ? { restoredFees: target.applications.map((a) => ({ feeId: a.feeId, interest: a.interest, capital: a.capital })) }
          : {}),
      },
    });
    return { movementId: movement.id, available };
  });
}

export type CreditMovement = {
  id: string;
  kind: "application" | "refund" | "cancellation";
  amount: number;
  createdAt: Date;
  createdBy: string;
  refundedOn: string | null;
  refundMethod: "bank_transfer" | "other" | null;
  refundReference: string | null;
  /** Nota de la devolución o motivo de la anulación. */
  note: string | null;
  /** En una anulación: el movimiento que anula. */
  cancelledMovementId: string | null;
  /** La anulación de este movimiento, si la tiene. */
  cancelledBy: { id: string; note: string | null; createdAt: Date; createdBy: string } | null;
  /** En una aplicación: mora y capital por cuota. */
  applications: { feeId: string; period: string; kind: FeeKind; interest: number; capital: number }[];
};

export type LotCreditOrigin =
  | { kind: "payment"; paymentId: string; reference: string | null }
  | { kind: "adjustment"; adjustmentId: string; reason: string | null; fee: { id: string; period: string; kind: FeeKind } | null };

export type LotCreditDetail = {
  id: string;
  amount: number;
  creditedAt: Date;
  origin: LotCreditOrigin;
  /** Wompi anuló el pago que lo originó: ya no cuenta, ni sus aplicaciones. */
  reversed: boolean;
  /** Valor menos aplicaciones y devoluciones no anuladas; 0 si se revirtió. */
  available: number;
  /** Del más antiguo al más nuevo. */
  movements: CreditMovement[];
};

/**
 * Saldos a favor del lote con su origen, lo disponible y el historial de
 * decisiones. Solo en el proyecto del alcance; no exige parámetros de mora.
 */
export async function listLotCredits(db: Db, scope: Scope): Promise<LotCreditDetail[]> {
  const [creditRows, movementRows, applicationRows] = await Promise.all([
    db
      .select({
        id: lotCredits.id,
        amount: lotCredits.amount,
        creditedAt: lotCredits.creditedAt,
        paymentId: lotCredits.paymentId,
        adjustmentId: lotCredits.adjustmentId,
        reference: paymentIntents.reference,
        adjustmentReason: adjustments.reason,
        feeId: fees.id,
        feePeriod: fees.period,
        feeKind: fees.kind,
        reversed: sql<number>`exists (select 1 from ${adjustments} as reversal
          where reversal.project_id = ${lotCredits.projectId} and reversal.payment_id = ${lotCredits.paymentId}
            and reversal.kind = 'payment_reversal')`,
      })
      .from(lotCredits)
      .leftJoin(payments, and(eq(payments.projectId, lotCredits.projectId), eq(payments.id, lotCredits.paymentId)))
      .leftJoin(paymentIntents, and(eq(paymentIntents.projectId, payments.projectId), eq(paymentIntents.id, payments.intentId)))
      .leftJoin(adjustments, and(eq(adjustments.projectId, lotCredits.projectId), eq(adjustments.id, lotCredits.adjustmentId)))
      .leftJoin(fees, and(eq(fees.projectId, adjustments.projectId), eq(fees.id, adjustments.feeId)))
      .where(and(eq(lotCredits.projectId, scope.projectId), eq(lotCredits.lotId, scope.lotId)))
      .orderBy(asc(lotCredits.creditedAt), asc(lotCredits.id)),
    db
      .select({
        id: lotCreditMovements.id,
        creditId: lotCreditMovements.lotCreditId,
        kind: lotCreditMovements.kind,
        amount: lotCreditMovements.amount,
        createdAt: lotCreditMovements.createdAt,
        createdBy: users.name,
        refundedOn: lotCreditMovements.refundedOn,
        refundMethod: lotCreditMovements.refundMethod,
        refundReference: lotCreditMovements.refundReference,
        note: lotCreditMovements.note,
        cancelledMovementId: lotCreditMovements.cancelledMovementId,
      })
      .from(lotCreditMovements)
      .innerJoin(users, eq(users.id, lotCreditMovements.createdBy))
      .where(and(eq(lotCreditMovements.projectId, scope.projectId), eq(lotCreditMovements.lotId, scope.lotId)))
      // A la misma hora, la anulación va después de lo que anula.
      .orderBy(asc(lotCreditMovements.createdAt), sql`${lotCreditMovements.kind} = 'cancellation'`, asc(lotCreditMovements.id)),
    db
      .select({
        movementId: lotCreditApplications.movementId,
        feeId: lotCreditApplications.feeId,
        period: fees.period,
        kind: fees.kind,
        interest: lotCreditApplications.interest,
        capital: lotCreditApplications.capital,
      })
      .from(lotCreditApplications)
      .innerJoin(fees, and(eq(fees.projectId, lotCreditApplications.projectId), eq(fees.id, lotCreditApplications.feeId)))
      .where(and(eq(lotCreditApplications.projectId, scope.projectId), eq(lotCreditApplications.lotId, scope.lotId)))
      .orderBy(asc(fees.period), asc(fees.id)),
  ]);

  const cancellations = new Map(
    movementRows.filter((m) => m.cancelledMovementId !== null).map((m) => [m.cancelledMovementId, m] as const),
  );
  const movements = movementRows.map(
    (m): CreditMovement & { creditId: string } => {
      const cancellation = cancellations.get(m.id);
      return {
        ...m,
        cancelledBy: cancellation
          ? { id: cancellation.id, note: cancellation.note, createdAt: cancellation.createdAt, createdBy: cancellation.createdBy }
          : null,
        applications: applicationRows
          .filter((a) => a.movementId === m.id)
          .map((a) => ({ feeId: a.feeId, period: a.period, kind: a.kind, interest: a.interest, capital: a.capital })),
      };
    },
  );

  return creditRows.map((c) => {
    const own: CreditMovement[] = movements.filter((m) => m.creditId === c.id);
    const used = own
      .filter((m) => m.kind !== "cancellation" && m.cancelledBy === null)
      .reduce((total, m) => total + m.amount, 0);
    const reversed = Boolean(c.reversed);
    const origin: LotCreditOrigin = c.paymentId
      ? { kind: "payment", paymentId: c.paymentId, reference: c.reference }
      : {
          kind: "adjustment",
          adjustmentId: c.adjustmentId ?? "",
          reason: c.adjustmentReason,
          fee: c.feeId && c.feePeriod && c.feeKind ? { id: c.feeId, period: c.feePeriod, kind: c.feeKind } : null,
        };
    return {
      id: c.id,
      amount: c.amount,
      creditedAt: c.creditedAt,
      origin,
      reversed,
      available: reversed ? 0 : c.amount - used,
      movements: own,
    };
  });
}
