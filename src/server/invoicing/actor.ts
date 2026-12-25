import "server-only";

import { WRITE_ROLES } from "@/config/roles";

import { type AuditEntry, recordAudit, recordSystemAudit } from "../audit";
import type { ProjectSession } from "../auth/staff-session";
import type { Db } from "../auth/types";
import { assertRole } from "../session";

/**
 * Las tareas en segundo plano (Inngest) facturan sin usuario: actúan como el
 * sistema, siempre dentro de un solo proyecto, y quedan en `audit_log` como tal.
 */
export type SystemInvoicingActor = { readonly system: true; readonly projectId: string };

/** Quién firma, envía o consulta una factura: un admin del panel o el sistema. */
export type InvoicingActor = ProjectSession | SystemInvoicingActor;

export const systemInvoicingActor = (projectId: string): SystemInvoicingActor => ({ system: true, projectId });

const isSystem = (actor: InvoicingActor): actor is SystemInvoicingActor => "system" in actor && actor.system === true;

/** Un usuario del panel necesita rol de escritura; el sistema siempre puede. */
export function assertInvoicingActor(actor: InvoicingActor): void {
  if (!isSystem(actor)) assertRole(actor, WRITE_ROLES);
}

export async function recordInvoicingAudit(db: Db, actor: InvoicingActor, entry: AuditEntry): Promise<void> {
  if (isSystem(actor)) await recordSystemAudit(db, entry);
  else await recordAudit(db, actor, entry);
}
