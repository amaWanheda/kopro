import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

import { residents } from "./residents";
import { units } from "./units";

export const otpChannel = pgEnum("otp_channel", ["whatsapp", "sms"]);

/**
 * Código de un solo uso para el ingreso del residente (cédula + apartamento +
 * código por WhatsApp, SMS como respaldo). Nunca se guarda el código en claro.
 */
export const otpChallenges = pgTable(
  "otp_challenges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conjuntoId: uuid("conjunto_id").notNull(),
    residentId: uuid("resident_id").notNull(),
    unitId: uuid("unit_id").notNull(),
    channel: otpChannel("channel").notNull(),
    /** Hash del código (HMAC-SHA256 hex). */
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: "otp_challenges_resident_fk",
      columns: [t.conjuntoId, t.residentId],
      foreignColumns: [residents.conjuntoId, residents.id],
    }),
    foreignKey({
      name: "otp_challenges_unit_fk",
      columns: [t.conjuntoId, t.unitId],
      foreignColumns: [units.conjuntoId, units.id],
    }),
    check("otp_challenges_code_hash_format", sql`${t.codeHash} ~ '^[0-9a-f]{64}$'`),
    check("otp_challenges_attempts_non_negative", sql`${t.attempts} >= 0`),
    check("otp_challenges_expires_after_created", sql`${t.expiresAt} > ${t.createdAt}`),
    index("otp_challenges_resident_created_idx").on(t.residentId, t.createdAt),
  ],
).enableRLS();
