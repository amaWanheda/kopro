import "server-only";

import { and, eq, isNull, sql } from "drizzle-orm";

import { DATA_CONSENT_VERSION } from "@/config/auth";
import { auditLog, lotResidents, lots, projects, residents } from "@/db/schema";
import type { ResidentLoginInput } from "@/lib/validation/login";

import { trySealResidentDocument } from "../crypto/pii";

import { hashDocument } from "./crypto";
import { releaseAttempt, reserveAttempt, type LoginDeps } from "./login-attempts";
import { createResidentSession, type ResidentSessionLimits } from "./resident-sessions";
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
 * Después de comprobar los datos: abre la sesión del residente, registra la
 * autorización de datos (Ley 1581) si aún no la había dado y deja todo en
 * `audit_log` con el residente como actor. Una sola transacción. Devuelve el
 * token de la sesión para la cookie.
 */
export async function recordResidentLogin(
  db: Db,
  input: {
    projectId: string;
    residentId: string;
    lotId: string;
    now: Date;
    limits: ResidentSessionLimits;
    /** La cédula con la que acaba de ingresar (ya comprobada): se guarda cifrada si aún no estaba. */
    cedula?: string;
  },
): Promise<{ token: string; expiresAt: Date }> {
  return db.transaction(async (tx) => {
    const [resident] = await tx
      .select({
        dataConsentAt: residents.dataConsentAt,
        dataConsentVersion: residents.dataConsentVersion,
        hasEncryptedDocument: sql<boolean>`${residents.documentEncrypted} is not null`.mapWith(Boolean),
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

    const actor = { actorType: "resident" as const, actorResidentId: input.residentId };

    if (!resident.dataConsentAt) {
      await tx
        .update(residents)
        .set({ dataConsentAt: input.now, dataConsentVersion: DATA_CONSENT_VERSION, dataConsentChannel: "portal" })
        .where(and(eq(residents.id, input.residentId), eq(residents.projectId, input.projectId)));

      // Solo campos no sensibles en antes/después (nada de cédula ni teléfono).
      await tx.insert(auditLog).values({
        projectId: input.projectId,
        ...actor,
        action: "resident.updated",
        entityType: "resident",
        entityId: input.residentId,
        before: { dataConsentAt: null, dataConsentVersion: resident.dataConsentVersion },
        after: { dataConsentAt: input.now.toISOString(), dataConsentVersion: DATA_CONSENT_VERSION },
        createdAt: input.now,
      });
    }

    const documentEncrypted =
      input.cedula && !resident.hasEncryptedDocument
        ? trySealResidentDocument({ projectId: input.projectId, residentId: input.residentId }, input.cedula)
        : null;
    if (documentEncrypted) {
      await tx
        .update(residents)
        .set({ documentEncrypted })
        .where(and(eq(residents.id, input.residentId), eq(residents.projectId, input.projectId)));
      // Sin el valor: solo que ya está guardada.
      await tx.insert(auditLog).values({
        projectId: input.projectId,
        ...actor,
        action: "resident.document_encrypted",
        entityType: "resident",
        entityId: input.residentId,
        before: { documentEncrypted: false },
        after: { documentEncrypted: true, source: "portal_login" },
        createdAt: input.now,
      });
    }

    const session = await createResidentSession(tx, {
      projectId: input.projectId,
      residentId: input.residentId,
      lotId: input.lotId,
      now: input.now,
      limits: input.limits,
    });

    await tx.insert(auditLog).values({
      projectId: input.projectId,
      ...actor,
      action: "auth.login",
      entityType: "resident",
      entityId: input.residentId,
      after: { lotId: input.lotId },
      createdAt: input.now,
    });
    return session;
  });
}
