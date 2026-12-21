import "server-only";

import { and, eq, isNull } from "drizzle-orm";

import { DATA_CONSENT_VERSION } from "@/config/auth";
import { auditLog, lotResidents, lots, projects, residents } from "@/db/schema";
import type { ResidentLoginInput } from "@/lib/validation/login";

import { hashDocument } from "./crypto";
import { releaseAttempt, reserveAttempt, type LoginDeps } from "./login-attempts";
import type { Db } from "./types";

export type ResidentTarget = { projectId: string; lotId: string; residentId: string };

/**
 * Busca al residente por proyecto activo + manzana + lote + cédula, limitando
 * los fallos por IP y por lote. Devuelve null en cualquier caso que no sea una
 * coincidencia exacta, sin decir cuál dato falló.
 */
export async function authenticateResident(
  deps: LoginDeps,
  input: ResidentLoginInput,
  ip: string,
): Promise<ResidentTarget | null> {
  const attempt = await reserveAttempt(deps, [
    { scope: "resident_ip", value: ip },
    {
      scope: "resident_lot",
      value: `${input.projectId}:${input.blockNumber}:${input.lotNumber}`,
    },
  ]);
  if (!attempt) return null;

  const [target] = await deps.db
    .select({ projectId: projects.id, lotId: lots.id, residentId: residents.id })
    .from(projects)
    .innerJoin(lots, eq(lots.projectId, projects.id))
    .innerJoin(
      lotResidents,
      and(eq(lotResidents.lotId, lots.id), eq(lotResidents.projectId, lots.projectId)),
    )
    .innerJoin(
      residents,
      and(
        eq(residents.id, lotResidents.residentId),
        eq(residents.projectId, lotResidents.projectId),
      ),
    )
    .where(
      and(
        eq(projects.id, input.projectId),
        eq(projects.status, "active"),
        eq(lots.blockNumber, input.blockNumber),
        eq(lots.lotNumber, input.lotNumber),
        eq(residents.documentHash, hashDocument(deps.secret, input.cedula)),
        isNull(residents.deletedAt),
      ),
    );
  if (!target) return null;

  await releaseAttempt(deps, attempt);
  return target;
}

export class ResidentLoginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResidentLoginError";
  }
}

/**
 * Después de comprobar los datos: vincula al residente con su usuario de
 * Supabase Auth, registra la autorización de datos (Ley 1581) si aún no la
 * había dado, y deja todo en `audit_log`. Una sola transacción.
 */
export async function recordResidentLogin(
  db: Db,
  input: {
    projectId: string;
    residentId: string;
    lotId: string;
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
      .where(
        and(
          eq(residents.id, input.residentId),
          eq(residents.projectId, input.projectId),
          isNull(residents.deletedAt),
        ),
      )
      .for("update");
    if (!resident) throw new ResidentLoginError("El residente no existe en el proyecto.");

    if (resident.authUserId && resident.authUserId !== input.authUserId) {
      throw new ResidentLoginError("El residente ya está vinculado a otro usuario.");
    }

    const [link] = await tx
      .select({ lotId: lotResidents.lotId })
      .from(lotResidents)
      .where(
        and(
          eq(lotResidents.projectId, input.projectId),
          eq(lotResidents.residentId, input.residentId),
          eq(lotResidents.lotId, input.lotId),
        ),
      );
    if (!link) throw new ResidentLoginError("El residente ya no está asociado al lote.");

    const changes: Partial<typeof residents.$inferInsert> = {};
    if (!resident.authUserId) changes.authUserId = input.authUserId;
    if (!resident.dataConsentAt) {
      changes.dataConsentAt = input.now;
      changes.dataConsentVersion = DATA_CONSENT_VERSION;
      changes.dataConsentChannel = "portal";
    }

    if (Object.keys(changes).length > 0) {
      await tx
        .update(residents)
        .set(changes)
        .where(and(eq(residents.id, input.residentId), eq(residents.projectId, input.projectId)));

      // Solo campos no sensibles en antes/después (nada de cédula ni teléfono).
      await tx.insert(auditLog).values({
        projectId: input.projectId,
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
      projectId: input.projectId,
      actorType: "user",
      actorUserId: input.authUserId,
      action: "auth.login",
      entityType: "resident",
      entityId: input.residentId,
      after: { lotId: input.lotId },
      createdAt: input.now,
    });
  });
}
