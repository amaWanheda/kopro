import "server-only";

import { and, eq, isNotNull, ne } from "drizzle-orm";

import type { StaffRole } from "@/config/roles";
import { accounts, projects, sessions, staffMembers, users, type STAFF_STATUSES } from "@/db/schema";

import type { Db } from "./types";

export type StaffStatus = (typeof STAFF_STATUSES)[number];

/** Usuario de la administración: datos de Better Auth (`users`) y de la app (`staff_members`). */
export type StaffMember = {
  userId: string;
  name: string;
  email: string;
  role: StaffRole;
  status: StaffStatus;
  /** Proyecto fijo; null para el superadmin. */
  projectId: string | null;
  /** Proyecto elegido por el superadmin en el selector. */
  activeProjectId: string | null;
};

const columns = {
  userId: staffMembers.userId,
  name: users.name,
  email: users.email,
  role: staffMembers.role,
  status: staffMembers.status,
  projectId: staffMembers.projectId,
  activeProjectId: staffMembers.activeProjectId,
};

/** Todos los usuarios de la administración (pocos: se filtran y ordenan en la app). */
export async function listStaffMembers(db: Db): Promise<StaffMember[]> {
  return db.select(columns).from(staffMembers).innerJoin(users, eq(users.id, staffMembers.userId));
}

export async function findStaffMember(db: Db, userId: string, opts: { forUpdate?: boolean } = {}) {
  const query = db
    .select(columns)
    .from(staffMembers)
    .innerJoin(users, eq(users.id, staffMembers.userId))
    .where(eq(staffMembers.userId, userId));
  const [row] = opts.forUpdate ? await query.for("update") : await query;
  return row ?? null;
}

export async function findStaffMemberByEmail(db: Db, email: string): Promise<StaffMember | null> {
  const [row] = await db
    .select(columns)
    .from(staffMembers)
    .innerJoin(users, eq(users.id, staffMembers.userId))
    .where(eq(users.email, email.trim().toLowerCase()));
  return row ?? null;
}

/**
 * Puede abrir sesión: activo y, salvo el superadmin, con su proyecto activo. Lo
 * comprueba Better Auth antes de crear cada sesión.
 */
export async function isActiveStaffUser(db: Db, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ projectId: staffMembers.projectId, projectStatus: projects.status })
    .from(staffMembers)
    .leftJoin(projects, eq(projects.id, staffMembers.projectId))
    .where(and(eq(staffMembers.userId, userId), eq(staffMembers.status, "active")));
  if (!row) return false;
  return row.projectId === null || row.projectStatus === "active";
}

/** Ya creó su contraseña (tiene credencial de correo y contraseña). */
export async function hasPassword(db: Db, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "credential"), isNotNull(accounts.password)));
  return Boolean(row);
}

/** Cierra al instante las sesiones del usuario (todas, o todas menos `exceptToken`). */
export async function revokeSessions(db: Db, userId: string, exceptToken?: string): Promise<void> {
  await db
    .delete(sessions)
    .where(exceptToken ? and(eq(sessions.userId, userId), ne(sessions.token, exceptToken)) : eq(sessions.userId, userId));
}

/** Fija la contraseña (hash de Better Auth): crea la credencial si aún no existe. */
export async function upsertPasswordHash(db: Db, userId: string, hash: string, now: Date): Promise<void> {
  const [current] = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "credential")));
  if (current) {
    await db.update(accounts).set({ password: hash, updatedAt: now }).where(eq(accounts.id, current.id));
    return;
  }
  await db
    .insert(accounts)
    .values({ accountId: userId, providerId: "credential", userId, password: hash, createdAt: now, updatedAt: now });
}
