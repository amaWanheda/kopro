import { sql } from "drizzle-orm";
import { check, index, jsonb, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { authUsers } from "drizzle-orm/supabase";

import { conjuntos } from "./conjuntos";

export const auditActorType = pgEnum("audit_actor_type", ["user", "system"]);

/**
 * Bitácora de toda acción sobre dinero o datos personales. Inmutable.
 * `before`/`after` no deben llevar cédulas, teléfonos ni tokens (Ley 1581).
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conjuntoId: uuid("conjunto_id")
      .notNull()
      .references(() => conjuntos.id),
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
    check("audit_log_action_not_empty", sql`length(trim(${t.action})) > 0`),
    index("audit_log_conjunto_created_idx").on(t.conjuntoId, t.createdAt),
    index("audit_log_entity_idx").on(t.conjuntoId, t.entityType, t.entityId),
  ],
).enableRLS();
