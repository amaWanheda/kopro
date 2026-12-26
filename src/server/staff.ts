import "server-only";

import { and, count, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { LOGIN_ROLES, type LoginRole, SUPERADMIN_ONLY } from "@/config/roles";
import { projects, staffMembers, staffProjectAccess, users } from "@/db/schema";
import { staffEmailSchema } from "@/lib/validation/login";

import { recordAudit, type AuditEntry } from "./audit";
import { revokePasswordLinks, sendPasswordLink, type LinkSettings } from "./auth/password-links";
import {
  findStaffMember,
  hasPassword,
  listAllProjectAccess,
  listProjectAccess,
  listStaffMembers,
  revokeSessions,
  type AccessibleProject,
  type StaffStatus,
} from "./auth/staff-members";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { uniqueViolation, UserError } from "./errors";
import type { Mailer } from "./mail";
import { withNamedLocks } from "./named-lock";
import { assertRole } from "./session";
import { assertAssignableRole } from "./staff-roles";
import { inTransaction } from "./transaction";

/*
 * Los usuarios del panel están en `users` (Better Auth), su rol y estado en
 * `staff_members` y sus proyectos en `staff_project_access`. Nunca se borran:
 * se desactivan. Solo el superadmin los gestiona, y él entra a todos los
 * proyectos: por eso ve a todos los usuarios.
 */

export { STAFF_STATUSES } from "@/db/schema";
export { assignableRoles } from "./staff-roles";
export type { StaffStatus, AccessibleProject };

export type StaffRow = {
  id: string;
  name: string;
  email: string;
  role: LoginRole;
  status: StaffStatus;
  /** Proyectos a los que entra (también los inactivos). Vacío para el superadmin, que entra a todos. */
  projects: AccessibleProject[];
};

const byName = (a: StaffRow, b: StaffRow) =>
  a.name.toLowerCase().localeCompare(b.name.toLowerCase(), "es") || a.id.localeCompare(b.id);

/** Todos los usuarios de la administración con sus proyectos. */
export async function listStaff(db: Db, session: ProjectSession): Promise<StaffRow[]> {
  assertRole(session, SUPERADMIN_ONLY);
  const [members, access] = await Promise.all([listStaffMembers(db), listAllProjectAccess(db)]);
  return members
    .map((m) => ({
      id: m.userId,
      name: m.name,
      email: m.email,
      role: m.role,
      status: m.status,
      projects: m.role === "superadmin" ? [] : (access.get(m.userId) ?? []),
    }))
    .sort(byName);
}

/** Máximo de proyectos por usuario en una petición: solo para acotar la entrada. */
const MAX_PROJECTS = 500;

const projectIdsSchema = z
  .array(z.uuid("Uno de los proyectos no es válido."), "Elige los proyectos.")
  .max(MAX_PROJECTS)
  .transform((ids) => [...new Set(ids)]);

/** Admin, consejo, contador y portero necesitan al menos un proyecto; el superadmin, ninguno (se ignoran). */
function requireProjectsForRole<T extends { role: LoginRole; projectIds: string[] }>(schema: z.ZodType<T>) {
  return schema
    .refine((v) => v.role === "superadmin" || v.projectIds.length > 0, {
      message: "Elige al menos un proyecto.",
      path: ["projectIds"],
    })
    .transform((v) => (v.role === "superadmin" ? { ...v, projectIds: [] } : v));
}

export const inviteStaffSchema = requireProjectsForRole(
  z.object({
    name: z.string("Falta el nombre.").trim().min(1, "Falta el nombre.").max(80),
    email: staffEmailSchema,
    role: z.enum(LOGIN_ROLES, "Elige el rol."),
    projectIds: projectIdsSchema,
  }),
);

export const updateStaffSchema = requireProjectsForRole(
  z.object({
    role: z.enum(LOGIN_ROLES, "Elige el rol."),
    active: z.boolean(),
    projectIds: projectIdsSchema,
  }),
);

type Deps = { db: Db; session: ProjectSession; now?: Date };

type MailDeps = Deps & { mailer: Mailer; settings: LinkSettings };

/**
 * Comprueba que se puedan asignar: cada proyecto existe y está activo, salvo
 * los que el usuario ya tenía (un acceso a un proyecto inactivo se conserva).
 */
async function assertAssignable(db: Db, projectIds: string[], alreadyHeld: ReadonlySet<string>): Promise<void> {
  const fresh = projectIds.filter((id) => !alreadyHeld.has(id));
  if (fresh.length === 0) return;
  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(inArray(projects.id, fresh), eq(projects.status, "active")));
  if (rows.length !== fresh.length) {
    throw new UserError("Uno de los proyectos no existe o está inactivo.", "projectIds");
  }
}

/** Escribe los accesos añadidos y quitados, con su registro en `audit_log` (misma transacción). */
async function applyAccessChanges(
  tx: Db,
  session: ProjectSession,
  userId: string,
  change: { added: string[]; removed: string[] },
  now: Date,
): Promise<void> {
  if (change.added.length > 0) {
    await tx.insert(staffProjectAccess).values(change.added.map((projectId) => ({ userId, projectId, createdAt: now })));
  }
  if (change.removed.length > 0) {
    await tx
      .delete(staffProjectAccess)
      .where(and(eq(staffProjectAccess.userId, userId), inArray(staffProjectAccess.projectId, change.removed)));
  }
  const entry = (projectId: string, action: string): AuditEntry => ({
    projectId,
    action,
    entityType: "staff",
    entityId: userId,
    ...(action === "staff.project_access_added" ? { after: { projectId } } : { before: { projectId } }),
  });
  const entries = [
    ...change.added.map((id) => entry(id, "staff.project_access_added")),
    ...change.removed.map((id) => entry(id, "staff.project_access_removed")),
  ];
  if (entries.length > 0) await recordAudit(tx, session, ...entries);
}

/**
 * Crea el usuario como invitado, con sus proyectos, y le envía el enlace para
 * crear su contraseña. Quien invita nunca ve ni escribe contraseñas. Todo en
 * una transacción: si el correo no sale, no queda el usuario.
 */
export async function inviteStaff(
  { db, session, mailer, settings, now = new Date() }: MailDeps,
  input: z.infer<typeof inviteStaffSchema>,
): Promise<string> {
  assertRole(session, SUPERADMIN_ONLY);
  assertAssignableRole(input.role);
  const userId = crypto.randomUUID();
  try {
    await db.transaction(async (tx) => {
      await assertAssignable(tx, input.projectIds, new Set());
      await tx.insert(users).values({ id: userId, name: input.name, email: input.email, createdAt: now, updatedAt: now });
      await tx.insert(staffMembers).values({ userId, role: input.role, status: "invited", createdAt: now });
      await recordAudit(tx, session, {
        projectId: session.projectId,
        action: "staff.invited",
        entityType: "staff",
        entityId: userId,
        after: { role: input.role, status: "invited" },
      });
      await applyAccessChanges(tx, session, userId, { added: input.projectIds, removed: [] }, now);
      await sendPasswordLink({ db: tx, mailer, settings, now }, { userId, email: input.email, name: input.name }, "invitation");
    });
  } catch (error) {
    if (uniqueViolation(error) === "users_email_unique") {
      throw new UserError("No se pudo invitar a ese correo: ya tiene un usuario.", "email");
    }
    throw error;
  }
  return userId;
}

/** Un usuario de la administración, o null. */
async function findStaff(db: Db, userId: string, forUpdate = false) {
  if (!z.uuid().safeParse(userId).success) return null;
  return findStaffMember(db, userId, { forUpdate });
}

/**
 * Cambia el rol, los proyectos o desactiva/reactiva. Nunca se borra un usuario.
 * Desactivar borra sus sesiones (sale del panel en la siguiente petición), anula
 * sus enlaces pendientes y ya no puede abrir sesiones nuevas. Quitar un
 * proyecto rige en la siguiente petición: la sesión vuelve a leer los accesos.
 */
export async function updateStaff(
  { db, session, now = new Date() }: Deps,
  userId: string,
  input: z.infer<typeof updateStaffSchema>,
): Promise<void> {
  assertRole(session, SUPERADMIN_ONLY);
  if (userId === session.authUserId) {
    throw new UserError("No puedes cambiar tu propio rol ni desactivarte.");
  }

  // Un solo cambio de usuarios a la vez: dos superadmin no pueden desactivarse en paralelo.
  await inTransaction(db, (tx) =>
    withNamedLocks(tx, ["staff_superadmins"], async () => {
      const current = await findStaff(tx, userId, true);
      if (!current) throw new UserError("El usuario no existe.");
      assertAssignableRole(input.role, current.role);
      const held = new Set((await listProjectAccess(tx, userId)).map((p) => p.id));
      await assertAssignable(tx, input.projectIds, held);
      const target = new Set(input.projectIds);
      const access = {
        added: input.projectIds.filter((id) => !held.has(id)),
        removed: [...held].filter((id) => !target.has(id)),
      };

      const wasActive = current.status !== "disabled";
      // Al reactivarlo vuelve a quedar invitado si aún no ha creado su contraseña.
      const reactivatedStatus: StaffStatus = (await hasPassword(tx, userId)) ? "active" : "invited";
      const before = { role: current.role, status: current.status };
      const after = {
        role: input.role,
        status: input.active ? (wasActive ? current.status : reactivatedStatus) : "disabled",
      } as const;
      const accessChanged = access.added.length > 0 || access.removed.length > 0;
      if (before.role === after.role && wasActive === input.active && !accessChanged) return;

      const losesSuperadmin =
        current.role === "superadmin" && current.status === "active" && (after.role !== "superadmin" || !input.active);
      if (losesSuperadmin && (await countActiveSuperadmins(tx)) <= 1) {
        throw new UserError("Debe quedar al menos un superadmin activo.");
      }

      const entry = { projectId: session.projectId, entityType: "staff", entityId: userId } as const;
      const entries: AuditEntry[] = [];
      if (before.role !== after.role) entries.push({ ...entry, action: "staff.role_changed", before, after });
      if (wasActive !== input.active) {
        entries.push({ ...entry, action: input.active ? "staff.reactivated" : "staff.deactivated", before, after });
      }
      if (entries.length > 0) await recordAudit(tx, session, ...entries);
      await applyAccessChanges(tx, session, userId, access, now);

      // El último proyecto elegido solo se conserva si sigue entre los suyos.
      const keepsActive =
        input.role === "superadmin" || (current.activeProjectId !== null && target.has(current.activeProjectId));
      await tx
        .update(staffMembers)
        .set({ role: input.role, status: after.status, ...(keepsActive ? {} : { activeProjectId: null }) })
        .where(eq(staffMembers.userId, userId));
      // El rol y los accesos se leen en cada petición: rigen desde la siguiente.
      if (!input.active) {
        await revokeSessions(tx, userId);
        await revokePasswordLinks(tx, userId, now);
      }
    }),
  );
}

/** Superadmin activos (ni desactivados ni con la invitación pendiente). */
async function countActiveSuperadmins(db: Db): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(staffMembers)
    .where(and(eq(staffMembers.role, "superadmin"), eq(staffMembers.status, "active")));
  return Number(row?.n ?? 0);
}

/**
 * Envía al usuario el enlace para fijar su contraseña: de invitación si aún no
 * la ha creado, de restablecimiento si ya la tiene.
 */
export async function sendStaffPasswordReset(
  { db, session, mailer, settings, now = new Date() }: MailDeps,
  userId: string,
): Promise<void> {
  assertRole(session, SUPERADMIN_ONLY);
  const user = await findStaff(db, userId);
  if (!user) throw new UserError("El usuario no existe.");
  if (user.status === "disabled") {
    throw new UserError("Reactiva al usuario antes de enviarle el enlace.");
  }
  const purpose = user.status === "invited" ? "invitation" : "reset";
  await db.transaction(async (tx) => {
    await recordAudit(tx, session, {
      projectId: session.projectId,
      action: "staff.password_reset_sent",
      entityType: "staff",
      entityId: userId,
      after: { role: user.role, purpose },
    });
    await sendPasswordLink({ db: tx, mailer, settings, now }, user, purpose);
  });
}
