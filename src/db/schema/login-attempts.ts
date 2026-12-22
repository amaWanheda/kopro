import { sql } from "drizzle-orm";
import { char, check, index, mysqlEnum, mysqlTable } from "drizzle-orm/mysql-core";

import { id, utcDatetime, utcNow } from "./columns";

export const LOGIN_ATTEMPT_SCOPES = [
  "resident_ip",
  "resident_lot",
  "staff_ip",
  "staff_user",
  /** Solicitudes de enlace para restablecer la contraseña (aparte, para no bloquear el ingreso). */
  "reset_ip",
  "reset_user",
] as const;

/**
 * Intentos fallidos de ingreso y solicitudes de restablecimiento, para limitarlos
 * por IP y por lote o usuario.
 * Es previa a la sesión, así que no tiene `project_id`. La IP, el lote y el
 * correo se guardan solo como HMAC; las filas vencidas se borran solas.
 */
export const loginAttempts = mysqlTable(
  "login_attempts",
  {
    id: id(),
    scope: mysqlEnum("scope", LOGIN_ATTEMPT_SCOPES).notNull(),
    keyHash: char("key_hash", { length: 64 }).notNull(),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    check("login_attempts_key_hash_format", sql`${t.keyHash} regexp '(?-i)^[0-9a-f]{64}$'`),
    index("login_attempts_key_created_idx").on(t.scope, t.keyHash, t.createdAt),
    index("login_attempts_created_idx").on(t.createdAt),
  ],
);
