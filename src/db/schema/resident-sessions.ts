import { sql } from "drizzle-orm";
import { char, check, foreignKey, index, mysqlTable, unique } from "drizzle-orm/mysql-core";

import { id, utcDatetime, utcNow, uuid } from "./columns";
import { lots } from "./lots";
import { residents } from "./residents";

/**
 * Sesiones del portal del residente. El token (256 bits aleatorios) solo vive en
 * la cookie del navegador: aquí se guarda su SHA-256 en hex. Cerrar sesión,
 * dar de baja al residente o quitarlo del lote borra la fila. Sin borrado en
 * cascada: el servidor las borra a propósito.
 */
export const residentSessions = mysqlTable(
  "resident_sessions",
  {
    id: id(),
    projectId: uuid("project_id").notNull(),
    residentId: uuid("resident_id").notNull(),
    /** Lote con el que ingresó: el portal muestra solo ese. */
    lotId: uuid("lot_id").notNull(),
    tokenHash: char("token_hash", { length: 64 }).notNull(),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    /** Vencimiento absoluto, aunque haya actividad. */
    expiresAt: utcDatetime("expires_at").notNull(),
    /** Sin actividad durante el plazo configurado, la sesión vence. */
    lastActivityAt: utcDatetime("last_activity_at").notNull().default(utcNow),
  },
  (t) => [
    unique("resident_sessions_token_hash_unique").on(t.tokenHash),
    // El residente y el lote deben ser del mismo proyecto de la sesión.
    foreignKey({
      name: "resident_sessions_resident_fk",
      columns: [t.projectId, t.residentId],
      foreignColumns: [residents.projectId, residents.id],
    }),
    foreignKey({
      name: "resident_sessions_lot_fk",
      columns: [t.projectId, t.lotId],
      foreignColumns: [lots.projectId, lots.id],
    }),
    check("resident_sessions_token_hash_format", sql`${t.tokenHash} regexp '(?-i)^[0-9a-f]{64}$'`),
    check("resident_sessions_expiry_after_creation", sql`${t.expiresAt} > ${t.createdAt}`),
    index("resident_sessions_resident_idx").on(t.projectId, t.residentId, t.lotId),
    index("resident_sessions_expires_idx").on(t.expiresAt),
  ],
);
