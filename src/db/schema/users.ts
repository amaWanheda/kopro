import { sql } from "drizzle-orm";
import {
  boolean,
  char,
  check,
  index,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  text,
  unique,
  varchar,
} from "drizzle-orm/mysql-core";

import { STAFF_ROLES } from "../../config/roles";

import { id, utcDatetime, utcNow, uuid } from "./columns";
import { projects } from "./projects";

/*
 * Usuarios de la administración. Las cuatro primeras tablas son las que exige
 * Better Auth (user, session, account, verification); las llaves de cada objeto
 * son los nombres de campo de Better Auth y las columnas van en snake_case. El
 * rol, el proyecto y el estado van aparte, en `staff_members`: Better Auth no
 * los conoce y el servidor los comprueba en cada acción.
 *
 * Los usuarios no se borran (se desactivan), así que ninguna llave foránea hacia
 * `users` borra en cascada.
 */

export const users = mysqlTable("users", {
  id: id(),
  name: varchar("name", { length: 80 }).notNull(),
  /** Siempre en minúsculas. */
  email: varchar("email", { length: 254 }).notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: utcDatetime("created_at").notNull().default(utcNow),
  updatedAt: utcDatetime("updated_at").notNull().default(utcNow),
});

/** Sesiones abiertas. Borrar las filas de un usuario cierra sus sesiones al instante. */
export const sessions = mysqlTable(
  "sessions",
  {
    id: id(),
    expiresAt: utcDatetime("expires_at").notNull(),
    token: varchar("token", { length: 255 }).notNull().unique(),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    updatedAt: utcDatetime("updated_at").notNull().default(utcNow),
    /** Siempre vacía: la app no guarda la IP de las sesiones (Ley 1581). */
    ipAddress: varchar("ip_address", { length: 45 }),
    userAgent: text("user_agent"),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
  },
  (t) => [index("sessions_user_id_idx").on(t.userId)],
);

/** Credenciales. Con correo y contraseña, `provider_id` = `credential` y `password` es el hash (scrypt). */
export const accounts = mysqlTable(
  "accounts",
  {
    id: id(),
    accountId: varchar("account_id", { length: 255 }).notNull(),
    providerId: varchar("provider_id", { length: 64 }).notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: utcDatetime("access_token_expires_at"),
    refreshTokenExpiresAt: utcDatetime("refresh_token_expires_at"),
    scope: text("scope"),
    password: varchar("password", { length: 255 }),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    updatedAt: utcDatetime("updated_at").notNull().default(utcNow),
  },
  (t) => [
    index("accounts_user_id_idx").on(t.userId),
    unique("accounts_provider_account_unique").on(t.providerId, t.accountId),
  ],
);

/** Tabla que Better Auth exige; la app no la usa (los enlaces van en `staff_password_tokens`). */
export const verifications = mysqlTable(
  "verifications",
  {
    id: id(),
    identifier: varchar("identifier", { length: 255 }).notNull(),
    value: text("value").notNull(),
    expiresAt: utcDatetime("expires_at").notNull(),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
    updatedAt: utcDatetime("updated_at").notNull().default(utcNow),
  },
  (t) => [index("verifications_identifier_idx").on(t.identifier)],
);

/** `invited`: aún no ha creado su contraseña. `disabled`: no puede ingresar. */
export const STAFF_STATUSES = ["invited", "active", "disabled"] as const;

/**
 * Rol y estado de cada usuario de la administración. Los proyectos a los que
 * entra están en `staff_project_access`; el rol es el mismo en todos ellos. El
 * superadmin no tiene filas allí: entra a todos.
 */
export const staffMembers = mysqlTable("staff_members", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id),
  role: mysqlEnum("role", STAFF_ROLES).notNull(),
  /**
   * Último proyecto elegido en el selector del panel. Es solo una preferencia:
   * en cada petición se vuelve a comprobar que el usuario tenga acceso.
   */
  activeProjectId: uuid("active_project_id").references(() => projects.id),
  status: mysqlEnum("status", STAFF_STATUSES).notNull().default("invited"),
  createdAt: utcDatetime("created_at").notNull().default(utcNow),
});

/** Proyectos a los que entra cada usuario que no es superadmin. */
export const staffProjectAccess = mysqlTable(
  "staff_project_access",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => staffMembers.userId),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    primaryKey({ name: "staff_project_access_pk", columns: [t.userId, t.projectId] }),
    index("staff_project_access_project_idx").on(t.projectId),
  ],
);

export const STAFF_TOKEN_PURPOSES = ["invitation", "reset"] as const;

/**
 * Enlaces de invitación y de restablecimiento: de un solo uso y con caducidad.
 * Solo se guarda el hash (SHA-256) del token; el token va únicamente en el correo.
 */
export const staffPasswordTokens = mysqlTable(
  "staff_password_tokens",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    purpose: mysqlEnum("purpose", STAFF_TOKEN_PURPOSES).notNull(),
    tokenHash: char("token_hash", { length: 64 }).notNull().unique(),
    expiresAt: utcDatetime("expires_at").notNull(),
    usedAt: utcDatetime("used_at"),
    createdAt: utcDatetime("created_at").notNull().default(utcNow),
  },
  (t) => [
    check("staff_password_tokens_hash_format", sql`${t.tokenHash} regexp '(?-i)^[0-9a-f]{64}$'`),
    index("staff_password_tokens_user_idx").on(t.userId),
  ],
);
