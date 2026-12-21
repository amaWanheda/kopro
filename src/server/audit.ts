import "server-only";

import { auditLog } from "@/db/schema";

import type { Db } from "./auth/types";

export type AuditEntry = {
  /** Null solo para lo que no es de un proyecto (`staff`, `ibc_rate`); la base lo exige. */
  projectId: string | null;
  action: string;
  entityType:
    | "lot"
    | "resident"
    | "staff"
    | "project"
    | "project_module"
    | "payment_intent"
    | "payment"
    | "lot_credit"
    | "payment_alert"
    | "ibc_rate"
    | "fee"
    | "fee_generation"
    | "fee_month"
    | "adjustment"
    | "resident_import";
  entityId: string;
  /** Sin cédulas, teléfonos, correos ni tokens (Ley 1581). */
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
};

/** Registra acciones de un usuario (panel o portal). Llámala en la misma transacción del cambio. */
export async function recordAudit(
  db: Db,
  actor: { authUserId: string },
  ...entries: AuditEntry[]
): Promise<void> {
  await db
    .insert(auditLog)
    .values(entries.map((e) => ({ ...e, actorType: "user" as const, actorUserId: actor.authUserId })));
}

/** Registra acciones del sistema (p. ej. el webhook de la pasarela), sin usuario. */
export async function recordSystemAudit(db: Db, ...entries: AuditEntry[]): Promise<void> {
  await db.insert(auditLog).values(entries.map((e) => ({ ...e, actorType: "system" as const, actorUserId: null })));
}
