import "server-only";

import { randomBytes } from "node:crypto";

import { and, asc, desc, eq, gt, inArray, isNotNull, isNull } from "drizzle-orm";

import { lotResidents, lots, paymentIntentAllocations, paymentIntents, projects } from "@/db/schema";
import { toBogotaDay } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import { type PaymentIntentInput, paymentIntentInputSchema } from "@/lib/validation/payment";

import { recordAudit } from "../audit";
import type { ResidentSession } from "../auth/resident-session";
import type { Db } from "../auth/types";
import { UserError } from "../errors";
import { assertRole, ForbiddenError } from "../session";
import { inTransaction } from "../transaction";

import { allocatePayment } from "./allocation";
import { advanceCharge } from "./fee-visibility";
import { computeLotBalance, toResidentBalance } from "./lot-fees";

export type PlannedAllocation = { feeId: string; period: string; interest: number; capital: number };

export type CreatedPaymentIntent = {
  id: string;
  reference: string;
  /** Pesos COP enteros, calculados aquí. */
  amount: number;
  allocation: PlannedAllocation[];
  /** `expiration-time` del checkout de Wompi (va en la firma). */
  expiresAt: Date;
  /** true si se devolvió un intento vigente en vez de crear otro. */
  reused: boolean;
};

const MINUTE_MS = 60_000;

const sameAllocation = (a: PlannedAllocation[], b: Omit<PlannedAllocation, "period">[]) =>
  a.length === b.length &&
  a.every((x) => b.some((y) => y.feeId === x.feeId && y.interest === x.interest && y.capital === x.capital));

/**
 * Referencia para Wompi: única, sin datos personales y con caracteres que
 * Wompi recomienda (letras, números y guiones). `KP-` + 24 hex = 27 caracteres.
 */
export function newPaymentReference(): string {
  return `KP-${randomBytes(12).toString("hex").toUpperCase()}`;
}

/**
 * Cuánto se cobra: el total del saldo visible, o un abono parcial entre el
 * mínimo del proyecto y ese total. Sin mínimo configurado, solo se paga el total.
 */
export function paymentAmount(
  input: Exclude<PaymentIntentInput, { mode: "advance" }>,
  balance: { total: number; minPartialPayment: number | null },
): number {
  if (balance.total <= 0) throw new UserError("No tienes saldo pendiente por pagar.");
  if (input.mode === "total") return balance.total;
  if (balance.minPartialPayment === null) {
    throw new UserError("En este proyecto solo se puede pagar el total.", "amount");
  }
  if (input.amount > balance.total) {
    throw new UserError(`El abono no puede superar tu saldo de ${formatCOP(balance.total)}.`, "amount");
  }
  if (input.amount < balance.minPartialPayment && input.amount !== balance.total) {
    throw new UserError(`El abono mínimo es de ${formatCOP(balance.minPartialPayment)}.`, "amount");
  }
  return input.amount;
}

/**
 * Crea un intento de pago `pending` del lote del residente y lo registra en
 * `audit_log`, en una sola transacción. NO es un pago y no cambia saldos.
 *
 * El monto sale del saldo calculado aquí (capital + mora a hoy) de las cuotas
 * visibles para el residente, o, por adelantado, del capital de la siguiente
 * cuota en orden (`advanceCharge`). Se guarda la imputación PREVISTA (mora y
 * capital por cuota, de la más antigua). El webhook la recalcula con la fecha
 * real del pago.
 *
 * Sin duplicados: si el mismo residente tiene un intento `pending` vigente
 * (le queda al menos el margen de reutilización del proyecto), con el mismo
 * monto e imputación y sin ninguna transacción conocida en Wompi, se devuelve
 * ese en vez de crear otro. Los demás vencen solos con su `expiration-time`
 * (vigencia del checkout del proyecto): Wompi no deja iniciar pagos con ellos.
 */
export async function createPaymentIntent(
  db: Db,
  session: ResidentSession,
  input: unknown,
  deps: { newReference?: () => string; today?: string; now?: Date } = {},
): Promise<CreatedPaymentIntent> {
  assertRole(session, ["residente"]);
  const parsed = paymentIntentInputSchema.parse(input);
  const reference = (deps.newReference ?? newPaymentReference)();
  const now = deps.now ?? new Date();
  const asOf = deps.today ?? toBogotaDay(now);
  const scope = { projectId: session.projectId, lotId: session.lotId };

  return inTransaction(db, async (tx) => {
    // Serializa los pagos del lote: dos clics seguidos no crean dos intentos. Va primero: en
    // REPEATABLE READ la instantánea se fija en la primera lectura sin bloqueo, y debe ver el
    // intento que el clic anterior acaba de crear y los pagos ya aplicados.
    await tx
      .select({ id: lots.id })
      .from(lots)
      .where(and(eq(lots.projectId, scope.projectId), eq(lots.id, scope.lotId)))
      .for("update");
    // Defensa extra: el residente sigue asociado al lote, dentro del proyecto de la sesión.
    const [link] = await tx
      .select({ lotId: lotResidents.lotId })
      .from(lotResidents)
      .where(
        and(
          eq(lotResidents.projectId, scope.projectId),
          eq(lotResidents.lotId, scope.lotId),
          eq(lotResidents.residentId, session.residentId),
        ),
      );
    if (!link) throw new ForbiddenError();

    const balance = toResidentBalance(await computeLotBalance(tx, scope, asOf));
    const { amount, items } =
      parsed.mode === "advance"
        ? advanceCharge(balance, parsed.feeId)
        : { amount: paymentAmount(parsed, balance), items: balance.fees };
    const { lines, unapplied } = allocatePayment(amount, items);
    if (unapplied !== 0) throw new Error("La imputación prevista no cubre el monto.");
    const allocation = lines
      .filter((l) => l.interestPaid + l.capitalPaid > 0)
      .map((l) => ({ feeId: l.feeId, period: l.period, interest: l.interestPaid, capital: l.capitalPaid }));

    const [checkout] = await tx
      .select({ ttl: projects.checkoutTtlMinutes, margin: projects.checkoutReuseMarginMinutes })
      .from(projects)
      .where(eq(projects.id, scope.projectId));
    if (!checkout) throw new Error("El proyecto de la sesión no existe.");

    const reuseUntil = new Date(now.getTime() + checkout.margin * MINUTE_MS);
    const reusable = await findReusableIntent(tx, { ...scope, residentId: session.residentId }, { purpose: "fees" }, amount, reuseUntil, allocation);
    if (reusable) return { ...reusable, allocation, reused: true };

    const expiresAt = new Date(now.getTime() + checkout.ttl * MINUTE_MS);
    expiresAt.setUTCMilliseconds(0);
    // Id generado aquí: MariaDB no tiene `returning` en Drizzle.
    const intent = { id: crypto.randomUUID(), reference, amount, expiresAt };
    await tx
      .insert(paymentIntents)
      .values({ ...intent, ...scope, residentId: session.residentId, provider: "wompi", createdAt: now });

    await tx.insert(paymentIntentAllocations).values(
      allocation.map((a) => ({ ...scope, intentId: intent.id, feeId: a.feeId, interest: a.interest, capital: a.capital })),
    );

    await recordAudit(tx, session, {
      projectId: scope.projectId,
      action: "payment_intent.created",
      entityType: "payment_intent",
      entityId: intent.id,
      after: {
        reference: intent.reference,
        amount: intent.amount,
        mode: parsed.mode,
        status: "pending",
        provider: "wompi",
        lotId: scope.lotId,
        residentId: session.residentId,
        balanceAsOf: asOf,
        expiresAt: intent.expiresAt.toISOString(),
        plannedAllocation: allocation,
      },
    });
    return { ...intent, allocation, reused: false };
  });
}

/** Qué paga el intento que se busca: cuotas (con su imputación) o una reserva concreta. */
type IntentTarget = { purpose: "fees" } | { purpose: "reservation"; reservationId: string };

/**
 * Intento `pending` del mismo residente y lote, para lo mismo (cuotas con la
 * misma imputación, o la misma reserva: nunca se mezclan), con el mismo monto,
 * que siga vigente después de `validAfter` y sin transacción conocida en Wompi
 * (una referencia con transacción no se puede repetir).
 */
async function findReusableIntent(
  tx: Db,
  owner: { projectId: string; lotId: string; residentId: string },
  target: IntentTarget,
  amount: number,
  validAfter: Date,
  allocation: PlannedAllocation[] = [],
): Promise<{ id: string; reference: string; amount: number; expiresAt: Date } | null> {
  const candidates = await tx
    .select({
      id: paymentIntents.id,
      reference: paymentIntents.reference,
      amount: paymentIntents.amount,
      expiresAt: paymentIntents.expiresAt,
    })
    .from(paymentIntents)
    .where(
      and(
        eq(paymentIntents.projectId, owner.projectId),
        eq(paymentIntents.lotId, owner.lotId),
        eq(paymentIntents.residentId, owner.residentId),
        eq(paymentIntents.status, "pending"),
        target.purpose === "fees"
          ? and(eq(paymentIntents.purpose, "fees"), isNull(paymentIntents.reservationId))
          : and(eq(paymentIntents.purpose, "reservation"), eq(paymentIntents.reservationId, target.reservationId)),
        eq(paymentIntents.amount, amount),
        isNull(paymentIntents.providerTransactionId),
        gt(paymentIntents.expiresAt, validAfter),
      ),
    )
    .orderBy(desc(paymentIntents.createdAt));
  if (candidates.length === 0) return null;
  // La reserva no tiene imputación: basta con que sea la misma reserva.
  if (target.purpose === "reservation") return candidates[0] ?? null;

  const planned = await tx
    .select({
      intentId: paymentIntentAllocations.intentId,
      feeId: paymentIntentAllocations.feeId,
      interest: paymentIntentAllocations.interest,
      capital: paymentIntentAllocations.capital,
    })
    .from(paymentIntentAllocations)
    .where(
      and(
        eq(paymentIntentAllocations.projectId, owner.projectId),
        eq(paymentIntentAllocations.lotId, owner.lotId),
        inArray(
          paymentIntentAllocations.intentId,
          candidates.map((c) => c.id),
        ),
      ),
    )
    .orderBy(asc(paymentIntentAllocations.feeId));
  return candidates.find((c) => sameAllocation(allocation, planned.filter((p) => p.intentId === c.id))) ?? null;
}

/** Intento de pago de una reserva, listo para el checkout de Wompi. */
export type ReservationIntent = { id: string; reference: string; amount: number; expiresAt: Date; reused: boolean };

/**
 * Dentro de la transacción del llamador (con el lote, la zona y la reserva ya
 * bloqueados): intento `pending` para pagar una reserva apartada. Sin
 * imputación, sin saldo y sin IBC: el monto es el valor guardado en la reserva,
 * nunca uno que llegue del cliente. Reutiliza el vigente de la misma reserva; si
 * no, crea otro que vence con la vigencia del checkout del proyecto, sin pasar
 * de `expiresAt` (el fin del apartado: un reintento no lo alarga).
 */
export async function createReservationIntent(
  tx: Db,
  session: ResidentSession,
  reservation: { id: string; price: number },
  expiresAt: Date,
  deps: { newReference?: () => string; now: Date },
): Promise<ReservationIntent> {
  const scope = { projectId: session.projectId, lotId: session.lotId };
  const owner = { ...scope, residentId: session.residentId };
  const [checkout] = await tx
    .select({ margin: projects.checkoutReuseMarginMinutes })
    .from(projects)
    .where(eq(projects.id, scope.projectId));
  if (!checkout) throw new Error("El proyecto de la sesión no existe.");
  // Vigente si le queda el margen de reutilización, o si vence con el apartado (no hay más tiempo que ese).
  const validAfter = new Date(Math.min(deps.now.getTime() + checkout.margin * MINUTE_MS, expiresAt.getTime() - 1));
  const target = { purpose: "reservation" as const, reservationId: reservation.id };
  const reusable = await findReusableIntent(tx, owner, target, reservation.price, validAfter);
  if (reusable) return { ...reusable, reused: true };

  const intent = { id: crypto.randomUUID(), reference: (deps.newReference ?? newPaymentReference)(), amount: reservation.price, expiresAt };
  await tx.insert(paymentIntents).values({
    ...intent,
    ...owner,
    provider: "wompi",
    purpose: "reservation",
    reservationId: reservation.id,
    createdAt: deps.now,
  });
  await recordAudit(tx, session, {
    projectId: scope.projectId,
    action: "payment_intent.created",
    entityType: "payment_intent",
    entityId: intent.id,
    after: {
      reference: intent.reference,
      amount: intent.amount,
      purpose: "reservation",
      reservationId: reservation.id,
      status: "pending",
      provider: "wompi",
      lotId: scope.lotId,
      residentId: session.residentId,
      expiresAt: intent.expiresAt.toISOString(),
    },
  });
  return { ...intent, reused: false };
}

/** ¿La reserva tiene un pago en curso en Wompi (transacción conocida, aún sin respuesta final)? */
export async function reservationPaymentInProgress(tx: Db, projectId: string, reservationId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: paymentIntents.id })
    .from(paymentIntents)
    .where(
      and(
        eq(paymentIntents.projectId, projectId),
        eq(paymentIntents.reservationId, reservationId),
        eq(paymentIntents.status, "pending"),
        isNotNull(paymentIntents.providerTransactionId),
      ),
    );
  return row !== undefined;
}
