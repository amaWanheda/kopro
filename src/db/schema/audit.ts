import { sql } from "drizzle-orm";
import { check, foreignKey, index, mysqlEnum, mysqlTable, varchar } from "drizzle-orm/mysql-core";

import { id, json, utcDatetime, utcNow, uuid } from "./columns";
import { projects } from "./projects";
import { residents } from "./residents";
import { users } from "./users";

/** `user`: la administración (`users`); `resident`: un residente en el portal; `system`: sin actor. */
export const AUDIT_ACTOR_TYPES = ["user", "resident", "system"] as const;

/**
 * Bitácora de toda acción sobre dinero o datos personales. Inmutable.
 * `before`/`after` no deben llevar cédulas, teléfonos ni tokens (Ley 1581).
 */
export const auditLog = mysqlTable(
  "audit_log",
  {
    id: id(),
    /** Null solo en lo que no es de un proyecto: usuarios del panel e IBC (nacional). */
    projectId: uuid("project_id").references(() => projects.id),
    actorType: mysqlEnum("actor_type", AUDIT_ACTOR_TYPES).notNull(),
    /** Usuario de la administración que actuó. Sin borrado en cascada: la bitácora no se pierde. */
    actorUserId: uuid("actor_user_id").references(() => users.id),
    /**
     * Residente que actuó desde el portal (del mismo proyecto de la fila). Los
     * residentes solo se dan de baja (nunca se borran), así que la llave se sostiene.
     */
    actorResidentId: uuid("actor_resident_id"),
    /** Verbo en inglés, p. ej. `payment.approved`, `fee.created`. */
    action: varchar("action", { length: 100 }).notNull(),
    entityType: varchar("entity_type", { length: 100 }).notNull(),
    entityId: varchar("entity_id", { length: 255 }).notNull(),
    before: json("before"),
    after: json("after"),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    check(
      "audit_log_actor_consistent",
      sql`(${t.actorType} = 'user') = (${t.actorUserId} is not null)
        and (${t.actorType} = 'resident') = (${t.actorResidentId} is not null)`,
    ),
    check("audit_log_single_actor", sql`${t.actorUserId} is null or ${t.actorResidentId} is null`),
    foreignKey({
      name: "audit_log_actor_resident_fk",
      columns: [t.projectId, t.actorResidentId],
      foreignColumns: [residents.projectId, residents.id],
    }),
    check(
      "audit_log_project_required",
      sql`${t.projectId} is not null or ${t.entityType} in ('staff', 'ibc_rate')`,
    ),
    check("audit_log_action_not_empty", sql`length(trim(${t.action})) > 0`),
    index("audit_log_project_created_idx").on(t.projectId, t.createdAt),
    index("audit_log_entity_idx").on(t.projectId, t.entityType, t.entityId),
  ],
);
