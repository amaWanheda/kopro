import "server-only";

import { randomUUID } from "node:crypto";

import { and, count, desc, eq, gt, isNull, lt, max, sql } from "drizzle-orm";
import { z } from "zod";

import { OTP_CONFIG } from "@/config/auth";
import { auditLog, otpChallenges, residents, units, unitResidents } from "@/db/schema";
import type { IdentifyInput } from "@/lib/validation/login";
import type { OtpChannel, OtpSender } from "@/server/messaging/otp-sender";

import { generateOtpCode, hashDocument, hashOtp, safeEqualHex } from "./crypto";
import type { Db } from "./types";

export type OtpDeps = {
  db: Db;
  sender: OtpSender;
  documentSecret: string;
  otpSecret: string;
  /** Inyectable para las pruebas. */
  now: () => Date;
};

/**
 * Resultado interno. Hacia el cliente SIEMPRE se responde igual (se envió el
 * código o no), para no revelar si una cédula o un apartamento existen.
 */
export type RequestOtpResult = {
  /** Id que guarda la cookie. Si no hubo envío es un id aleatorio sin reto. */
  challengeId: string;
  status: "sent" | "not_found" | "ambiguous" | "rate_limited";
};

const uuidSchema = z.uuid();

const minutes = (n: number) => n * 60_000;

type Target = { conjuntoId: string; residentId: string; unitId: string; phone: string };

/** Paso 1: cédula + torre + apartamento → código por WhatsApp. */
export async function requestOtp(deps: OtpDeps, input: IdentifyInput): Promise<RequestOtpResult> {
  const documentHash = hashDocument(deps.documentSecret, input.cedula);

  const matches = await deps.db
    .select({
      conjuntoId: residents.conjuntoId,
      residentId: residents.id,
      unitId: units.id,
      phone: residents.phone,
    })
    .from(residents)
    .innerJoin(
      unitResidents,
      and(
        eq(unitResidents.residentId, residents.id),
        eq(unitResidents.conjuntoId, residents.conjuntoId),
      ),
    )
    .innerJoin(
      units,
      and(eq(units.id, unitResidents.unitId), eq(units.conjuntoId, unitResidents.conjuntoId)),
    )
    .where(
      and(
        eq(residents.documentHash, documentHash),
        sql`upper(trim(${units.number})) = ${input.unit}`,
        input.tower === null
          ? isNull(units.tower)
          : sql`upper(trim(${units.tower})) = ${input.tower}`,
      ),
    )
    .limit(2);

  const [target] = matches;
  if (!target) return { challengeId: randomUUID(), status: "not_found" };
  // La misma cédula y el mismo apartamento en dos conjuntos: no adivinamos.
  if (matches.length > 1) return { challengeId: randomUUID(), status: "ambiguous" };

  return createChallenge(deps, target, "whatsapp");
}

/**
 * Reenvío (p. ej. por SMS) a partir del reto en curso. No vuelve a pedir la
 * cédula: el reto ya identifica al residente y a la unidad.
 */
export async function resendOtp(
  deps: OtpDeps,
  previousChallengeId: string,
  channel: OtpChannel,
): Promise<RequestOtpResult> {
  if (!uuidSchema.safeParse(previousChallengeId).success) {
    return { challengeId: randomUUID(), status: "not_found" };
  }
  const [previous] = await deps.db
    .select({
      conjuntoId: otpChallenges.conjuntoId,
      residentId: otpChallenges.residentId,
      unitId: otpChallenges.unitId,
      phone: residents.phone,
    })
    .from(otpChallenges)
    .innerJoin(
      residents,
      and(
        eq(residents.id, otpChallenges.residentId),
        eq(residents.conjuntoId, otpChallenges.conjuntoId),
      ),
    )
    .where(and(eq(otpChallenges.id, previousChallengeId), isNull(otpChallenges.consumedAt)));

  if (!previous) return { challengeId: previousChallengeId, status: "not_found" };
  return createChallenge(deps, previous, channel);
}

async function createChallenge(
  deps: OtpDeps,
  target: Target,
  channel: OtpChannel,
): Promise<RequestOtpResult> {
  const now = deps.now();
  const challengeId = randomUUID();
  const code = generateOtpCode(OTP_CONFIG.codeLength);

  const created = await deps.db.transaction(async (tx) => {
    // Bloquea al residente para que dos solicitudes simultáneas no se salten el límite.
    await tx
      .select({ id: residents.id })
      .from(residents)
      .where(and(eq(residents.id, target.residentId), eq(residents.conjuntoId, target.conjuntoId)))
      .for("update");

    const [recent] = await tx
      .select({ total: count(), last: max(otpChallenges.createdAt) })
      .from(otpChallenges)
      .where(
        and(
          eq(otpChallenges.conjuntoId, target.conjuntoId),
          eq(otpChallenges.residentId, target.residentId),
          gt(otpChallenges.createdAt, new Date(now.getTime() - minutes(OTP_CONFIG.windowMinutes))),
        ),
      );

    const total = recent?.total ?? 0;
    const last = recent?.last ?? null;
    if (total >= OTP_CONFIG.maxCodesPerWindow) return false;
    if (last && now.getTime() - last.getTime() < OTP_CONFIG.resendCooldownSeconds * 1000) {
      return false;
    }

    await tx.insert(otpChallenges).values({
      id: challengeId,
      conjuntoId: target.conjuntoId,
      residentId: target.residentId,
      unitId: target.unitId,
      channel,
      codeHash: hashOtp(deps.otpSecret, challengeId, code),
      createdAt: now,
      expiresAt: new Date(now.getTime() + minutes(OTP_CONFIG.ttlMinutes)),
    });

    await tx.insert(auditLog).values({
      conjuntoId: target.conjuntoId,
      actorType: "system",
      action: "auth.otp_requested",
      entityType: "resident",
      entityId: target.residentId,
      after: { challengeId, channel, unitId: target.unitId },
      createdAt: now,
    });
    return true;
  });

  if (!created) return { challengeId: randomUUID(), status: "rate_limited" };

  await deps.sender.send({
    channel,
    to: target.phone,
    code,
    expiresInMinutes: OTP_CONFIG.ttlMinutes,
  });
  return { challengeId, status: "sent" };
}

export type VerifyOtpResult =
  | { ok: true; conjuntoId: string; residentId: string; unitId: string }
  | { ok: false; reason: "invalid" | "expired" | "locked" };

/**
 * Paso 2: verifica el código. Cada intento suma antes de comparar, en una sola
 * sentencia, así que el límite se respeta aunque lleguen intentos en paralelo.
 * Solo vale el último código pedido por el residente.
 */
export async function verifyOtp(
  deps: OtpDeps,
  challengeId: string,
  code: string,
): Promise<VerifyOtpResult> {
  if (!uuidSchema.safeParse(challengeId).success) return { ok: false, reason: "invalid" };
  const now = deps.now();

  const [challenge] = await deps.db
    .update(otpChallenges)
    .set({ attempts: sql`${otpChallenges.attempts} + 1` })
    .where(
      and(
        eq(otpChallenges.id, challengeId),
        isNull(otpChallenges.consumedAt),
        gt(otpChallenges.expiresAt, now),
        lt(otpChallenges.attempts, OTP_CONFIG.maxVerifyAttempts),
        sql`not exists (
          select 1 from ${otpChallenges} as newer
          where newer.resident_id = ${otpChallenges.residentId}
            and newer.conjunto_id = ${otpChallenges.conjuntoId}
            and newer.created_at > ${otpChallenges.createdAt}
        )`,
      ),
    )
    .returning();

  if (!challenge) return { ok: false, reason: await failureReason(deps.db, challengeId, now) };

  const matches = safeEqualHex(challenge.codeHash, hashOtp(deps.otpSecret, challengeId, code));
  if (!matches) {
    return {
      ok: false,
      reason: challenge.attempts >= OTP_CONFIG.maxVerifyAttempts ? "locked" : "invalid",
    };
  }

  const [consumed] = await deps.db
    .update(otpChallenges)
    .set({ consumedAt: now })
    .where(and(eq(otpChallenges.id, challengeId), isNull(otpChallenges.consumedAt)))
    .returning({ id: otpChallenges.id });
  if (!consumed) return { ok: false, reason: "invalid" };

  return {
    ok: true,
    conjuntoId: challenge.conjuntoId,
    residentId: challenge.residentId,
    unitId: challenge.unitId,
  };
}

async function failureReason(
  db: Db,
  challengeId: string,
  now: Date,
): Promise<"invalid" | "expired" | "locked"> {
  const [row] = await db
    .select({
      attempts: otpChallenges.attempts,
      expiresAt: otpChallenges.expiresAt,
      consumedAt: otpChallenges.consumedAt,
    })
    .from(otpChallenges)
    .where(eq(otpChallenges.id, challengeId))
    .orderBy(desc(otpChallenges.createdAt))
    .limit(1);
  if (!row || row.consumedAt) return "invalid";
  if (row.attempts >= OTP_CONFIG.maxVerifyAttempts) return "locked";
  if (row.expiresAt <= now) return "expired";
  return "invalid";
}
