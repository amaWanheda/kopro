import { sql } from "drizzle-orm";
import { check, index, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const loginAttemptScope = pgEnum("login_attempt_scope", [
  "resident_ip",
  "resident_lot",
  "staff_ip",
  "staff_user",
  /** Solicitudes de enlace para restablecer la contraseña (aparte, para no bloquear el ingreso). */
  "reset_ip",
  "reset_user",
]);

/**
 * Intentos fallidos de ingreso y solicitudes de restablecimiento, para limitarlos
 * por IP y por lote o usuario.
 * Es previa a la sesión, así que no tiene `project_id`. La IP, el lote y el
 * correo se guardan solo como HMAC; las filas vencidas se borran solas.
 */
export const loginAttempts = pgTable(
  "login_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    scope: loginAttemptScope("scope").notNull(),
    keyHash: text("key_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("login_attempts_key_hash_format", sql`${t.keyHash} ~ '^[0-9a-f]{64}$'`),
    index("login_attempts_key_created_idx").on(t.scope, t.keyHash, t.createdAt),
    index("login_attempts_created_idx").on(t.createdAt),
  ],
).enableRLS();
