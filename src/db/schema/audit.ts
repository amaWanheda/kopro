import { sql } from "drizzle-orm";
import { check, index, jsonb, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { authUsers } from "drizzle-orm/supabase";

import { projects } from "./projects";

export const auditActorType = pgEnum("audit_actor_type", ["user", "system"]);

/**
 * Bitácora de toda acción sobre dinero o datos personales. Inmutable.
 * `before`/`after` no deben llevar cédulas, teléfonos ni tokens (Ley 1581).
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Null solo en lo que no es de un proyecto: usuarios del panel e IBC (nacional). */
    projectId: uuid("project_id").references(() => projects.id),
    actorType: auditActorType("actor_type").notNull(),
    /** Null cuando actúa el sistema (p. ej. el webhook de la pasarela). */
    actorUserId: uuid("actor_user_id").references(() => authUsers.id),
    /** Verbo en inglés, p. ej. `payment.approved`, `fee.created`. */
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    before: jsonb("before"),
    after: jsonb("after"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "audit_log_actor_consistent",
      sql`(${t.actorType} = 'user') = (${t.actorUserId} is not null)`,
    ),
    check(
      "audit_log_project_required",
      sql`${t.projectId} is not null or ${t.entityType} in ('staff', 'ibc_rate')`,
    ),
    check("audit_log_action_not_empty", sql`length(trim(${t.action})) > 0`),
    index("audit_log_project_created_idx").on(t.projectId, t.createdAt),
    index("audit_log_entity_idx").on(t.projectId, t.entityType, t.entityId),
  ],
).enableRLS();
