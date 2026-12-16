import "server-only";

import { and, eq } from "drizzle-orm";

import { DATA_CONSENT_VERSION } from "@/config/auth";
import { auditLog, residents, unitResidents } from "@/db/schema";

import type { Db } from "./types";

export class ResidentLoginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResidentLoginError";
  }
}

/**
 * Después de verificar el código: vincula al residente con su usuario de
 * Supabase Auth, registra la autorización de datos (Ley 1581) si aún no la
 * había dado, y deja todo en `audit_log`. Una sola transacción.
 */
export async function recordResidentLogin(
  db: Db,
  input: {
    conjuntoId: string;
    residentId: string;
    unitId: string;
    authUserId: string;
    now: Date;
  },
): Promise<void> {
  await db.transaction(async (tx) => {
    const [resident] = await tx
      .select({
        authUserId: residents.authUserId,
        dataConsentAt: residents.dataConsentAt,
        dataConsentVersion: residents.dataConsentVersion,
      })
      .from(residents)
      .where(and(eq(residents.id, input.residentId), eq(residents.conjuntoId, input.conjuntoId)))
      .for("update");
    if (!resident) throw new ResidentLoginError("El residente no existe en el conjunto.");

    if (resident.authUserId && resident.authUserId !== input.authUserId) {
      throw new ResidentLoginError("El residente ya está vinculado a otro usuario.");
    }

    const [link] = await tx
      .select({ unitId: unitResidents.unitId })
      .from(unitResidents)
      .where(
        and(
          eq(unitResidents.conjuntoId, input.conjuntoId),
          eq(unitResidents.residentId, input.residentId),
          eq(unitResidents.unitId, input.unitId),
        ),
      );
    if (!link) throw new ResidentLoginError("El residente ya no está asociado a la unidad.");

    const changes: Partial<typeof residents.$inferInsert> = {};
    if (!resident.authUserId) changes.authUserId = input.authUserId;
    if (!resident.dataConsentAt) {
      changes.dataConsentAt = input.now;
      changes.dataConsentVersion = DATA_CONSENT_VERSION;
    }

    if (Object.keys(changes).length > 0) {
      await tx
        .update(residents)
        .set(changes)
        .where(and(eq(residents.id, input.residentId), eq(residents.conjuntoId, input.conjuntoId)));

      // Solo campos no sensibles en antes/después (nada de cédula ni teléfono).
      await tx.insert(auditLog).values({
        conjuntoId: input.conjuntoId,
        actorType: "user",
        actorUserId: input.authUserId,
        action: "resident.updated",
        entityType: "resident",
        entityId: input.residentId,
        before: {
          authUserId: resident.authUserId,
          dataConsentAt: resident.dataConsentAt?.toISOString() ?? null,
          dataConsentVersion: resident.dataConsentVersion,
        },
        after: {
          authUserId: changes.authUserId ?? resident.authUserId,
          dataConsentAt: (changes.dataConsentAt ?? resident.dataConsentAt)?.toISOString() ?? null,
          dataConsentVersion: changes.dataConsentVersion ?? resident.dataConsentVersion,
        },
        createdAt: input.now,
      });
    }

    await tx.insert(auditLog).values({
      conjuntoId: input.conjuntoId,
      actorType: "user",
      actorUserId: input.authUserId,
      action: "auth.login",
      entityType: "resident",
      entityId: input.residentId,
      after: { unitId: input.unitId },
      createdAt: input.now,
    });
  });
}
