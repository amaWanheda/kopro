import "server-only";

import { and, asc, eq, isNotNull, ne } from "drizzle-orm";

import type { LoginRole } from "@/config/roles";
import {
  accounts,
  projects,
  sessions,
  staffMembers,
  staffProjectAccess,
  users,
  type STAFF_STATUSES,
} from "@/db/schema";

import type { Db } from "./types";

export type StaffStatus = (typeof STAFF_STATUSES)[number];

/** Usuario de la administración: datos de Better Auth (`users`) y de la app (`staff_members`). */
export type StaffMember = {
  userId: string;
  name: string;
  email: string;
  role: LoginRole;
  status: StaffStatus;
  /** Último proyecto elegido en el selector (sin garantía de acceso: compruébalo). */
  activeProjectId: string | null;
};

const columns = {
  userId: staffMembers.userId,
  name: users.name,
  email: users.email,
  role: staffMembers.role,
  status: staffMembers.status,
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

/** Proyecto al que un usuario tiene acceso, con su estado. */
export type AccessibleProject = { id: string; name: string; active: boolean };

/**
 * Proyectos de `staff_project_access` del usuario (también los inactivos),
 * ordenados por nombre. El superadmin no tiene filas: entra a todos.
 */
export async function listProjectAccess(db: Db, userId: string): Promise<AccessibleProject[]> {
  const rows = await db
    .select({ id: projects.id, name: projects.name, status: projects.status })
    .from(staffProjectAccess)
    .innerJoin(projects, eq(projects.id, staffProjectAccess.projectId))
    .where(eq(staffProjectAccess.userId, userId))
    .orderBy(asc(projects.name), asc(projects.id));
  return rows.map((r) => ({ id: r.id, name: r.name, active: r.status === "active" }));
}

/** Los proyectos activos a los que el usuario puede entrar (sin contar el rol superadmin). */
export async function listActiveProjectAccess(db: Db, userId: string): Promise<AccessibleProject[]> {
  return (await listProjectAccess(db, userId)).filter((p) => p.active);
}

/** Accesos de todos los usuarios (pocos), por id de usuario. */
export async function listAllProjectAccess(db: Db): Promise<Map<string, AccessibleProject[]>> {
  const rows = await db
    .select({ userId: staffProjectAccess.userId, id: projects.id, name: projects.name, status: projects.status })
    .from(staffProjectAccess)
    .innerJoin(projects, eq(projects.id, staffProjectAccess.projectId))
    .orderBy(asc(projects.name), asc(projects.id));
  const byUser = new Map<string, AccessibleProject[]>();
  for (const r of rows) {
    const list = byUser.get(r.userId) ?? [];
    list.push({ id: r.id, name: r.name, active: r.status === "active" });
    byUser.set(r.userId, list);
  }
  return byUser;
}

/**
 * Puede abrir sesión: activo y, salvo el superadmin, con acceso a algún proyecto
 * activo. Lo comprueba Better Auth antes de crear cada sesión.
 */
export async function isActiveStaffUser(db: Db, userId: string): Promise<boolean> {
  const member = await findStaffMember(db, userId);
  if (!member || member.status !== "active") return false;
  if (member.role === "superadmin") return true;
  return (await listActiveProjectAccess(db, userId)).length > 0;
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
