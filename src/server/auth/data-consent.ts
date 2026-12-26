import "server-only";

import { and, eq, isNull } from "drizzle-orm";

import { DATA_CONSENT_VERSION } from "@/config/auth";
import { auditLog, residents } from "@/db/schema";

import { hasCurrentDataConsent } from "./resident-sessions";
import type { Db } from "./types";

export type DataConsentResult =
  /** Se guardó la aceptación. */
  | "accepted"
  /** Ya tenía aceptada la versión vigente: no se escribió nada. */
  | "already_accepted"
  /** La versión que se le mostró ya no es la vigente: no se guardó nada. */
  | "stale_version"
  /** El residente ya no existe o fue dado de baja. */
  | "not_found";

/**
 * Guarda que el residente aceptó la versión vigente de la política de datos
 * (Ley 1581): fecha, medio `portal` y versión, con la fila bloqueada en una
 * transacción. El proyecto y el residente salen de la sesión, nunca del cliente.
 * En `audit_log` quedan la autorización anterior y la nueva (sin cédula, teléfono
 * ni correo), para conservar la prueba de ambas.
 */
export async function acceptDataConsent(
  db: Db,
  input: { projectId: string; residentId: string; shownVersion: string; now: Date },
): Promise<DataConsentResult> {
  if (input.shownVersion !== DATA_CONSENT_VERSION) return "stale_version";

  return db.transaction(async (tx) => {
    const where = and(
      eq(residents.id, input.residentId),
      eq(residents.projectId, input.projectId),
      isNull(residents.deletedAt),
    );
    const [resident] = await tx
      .select({
        dataConsentAt: residents.dataConsentAt,
        dataConsentVersion: residents.dataConsentVersion,
        dataConsentChannel: residents.dataConsentChannel,
      })
      .from(residents)
      .where(where)
      .for("update");
    if (!resident) return "not_found";
    if (hasCurrentDataConsent(resident.dataConsentVersion)) return "already_accepted";

    const after = { dataConsentAt: input.now, dataConsentVersion: DATA_CONSENT_VERSION, dataConsentChannel: "portal" as const };
    await tx.update(residents).set(after).where(where);

    await tx.insert(auditLog).values({
      projectId: input.projectId,
      actorType: "resident",
      actorResidentId: input.residentId,
      action: "resident.updated",
      entityType: "resident",
      entityId: input.residentId,
      before: {
        dataConsentAt: resident.dataConsentAt?.toISOString() ?? null,
        dataConsentVersion: resident.dataConsentVersion,
        dataConsentChannel: resident.dataConsentChannel,
      },
      after: { ...after, dataConsentAt: input.now.toISOString() },
      createdAt: input.now,
    });
    return "accepted";
  });
}
