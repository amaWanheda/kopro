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
    | "extraordinary_fee"
    | "adjustment"
    | "resident_import"
    | "invoice"
    | "credit_note"
    | "credit_note_request"
    | "document_delivery"
    | "peace_certificate"
    | "certificate_signer"
    | "reservation_zone"
    | "reservation_closure"
    | "reservation"
    | "reservation_refund"
    | "pqr_request"
    | "pqr_settings"
    | "circular"
    | "maintenance_order"
    | "maintenance_plan"
    | "gate_announcement"
    | "gate_visit"
    | "gate_package"
    | "gate_purge";
  entityId: string;
  /** Sin cédulas, teléfonos, correos ni tokens (Ley 1581). */
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
};

/**
 * Quién actúa: un usuario de la administración (`users.id`) o un residente desde
 * el portal (`residents.id`). Las sesiones del panel y del portal ya lo cumplen.
 */
export type AuditActor = { authUserId: string } | { role: "residente"; residentId: string };

function actorColumns(actor: AuditActor) {
  return "authUserId" in actor
    ? { actorType: "user" as const, actorUserId: actor.authUserId, actorResidentId: null }
    : { actorType: "resident" as const, actorUserId: null, actorResidentId: actor.residentId };
}

/** Registra acciones de un usuario (panel o portal). Llámala en la misma transacción del cambio. */
export async function recordAudit(db: Db, actor: AuditActor, ...entries: AuditEntry[]): Promise<void> {
  const columns = actorColumns(actor);
  await db.insert(auditLog).values(entries.map((e) => ({ ...e, ...columns })));
}

/** Registra acciones del sistema (p. ej. el webhook de la pasarela), sin usuario. */
export async function recordSystemAudit(db: Db, ...entries: AuditEntry[]): Promise<void> {
  await db.insert(auditLog).values(entries.map((e) => ({ ...e, actorType: "system" as const, actorUserId: null, actorResidentId: null })));
}
