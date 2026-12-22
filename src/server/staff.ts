import "server-only";

import { and, count, eq } from "drizzle-orm";
import { z } from "zod";

import { STAFF_ROLES, SUPERADMIN_ONLY, type StaffRole } from "@/config/roles";
import { staffMembers, users } from "@/db/schema";
import { staffEmailSchema } from "@/lib/validation/login";

import { recordAudit, type AuditEntry } from "./audit";
import { revokePasswordLinks, sendPasswordLink, type LinkSettings } from "./auth/password-links";
import {
  findStaffMember,
  hasPassword,
  listStaffMembers,
  revokeSessions,
  type StaffMember,
  type StaffStatus,
} from "./auth/staff-members";
import type { ProjectSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { uniqueViolation, UserError } from "./errors";
import type { Mailer } from "./mail";
import { withNamedLocks } from "./named-lock";
import { assertRole } from "./session";
import { inTransaction } from "./transaction";

/*
 * Los usuarios del panel están en `users` (Better Auth) y su rol, proyecto y
 * estado en `staff_members`. Nunca se borran: se desactivan.
 */

export { STAFF_STATUSES } from "@/db/schema";
export type { StaffStatus };

export type StaffRow = {
  id: string;
  name: string;
  email: string;
  role: StaffRole;
  status: StaffStatus;
  /** Proyecto fijo; null para el superadmin, que no pertenece a ninguno. */
  projectId: string | null;
};

const toRow = (m: StaffMember): StaffRow => ({
  id: m.userId,
  name: m.name,
  email: m.email,
  role: m.role,
  status: m.status,
  projectId: m.projectId,
});

/** Se ve desde el proyecto: es suyo, o es superadmin (que es de todos). Nunca los de otro proyecto. */
const visibleFrom = (projectId: string) => (row: { role: StaffRole; projectId: string | null }) =>
  row.role === "superadmin" || row.projectId === projectId;

const byName = (a: StaffRow, b: StaffRow) =>
  a.name.toLowerCase().localeCompare(b.name.toLowerCase(), "es") || a.id.localeCompare(b.id);

/** Usuarios que se ven desde el proyecto de la sesión: los suyos y los superadmin. */
export async function listStaff(db: Db, session: ProjectSession): Promise<StaffRow[]> {
  assertRole(session, SUPERADMIN_ONLY);
  return (await listStaffMembers(db)).filter(visibleFrom(session.projectId)).map(toRow).sort(byName);
}

export const inviteStaffSchema = z.object({
  name: z.string("Falta el nombre.").trim().min(1, "Falta el nombre.").max(80),
  email: staffEmailSchema,
  role: z.enum(STAFF_ROLES, "Elige el rol."),
});

export const updateStaffSchema = z.object({
  role: z.enum(STAFF_ROLES, "Elige el rol."),
  active: z.boolean(),
});

type Deps = { db: Db; session: ProjectSession; now?: Date };
type MailDeps = Deps & { mailer: Mailer; settings: LinkSettings };

/** El superadmin no tiene proyecto fijo; los demás quedan en el de la sesión. */
function placement(role: StaffRole, projectId: string) {
  return role === "superadmin"
    ? { projectId: null, activeProjectId: null }
    : { projectId, activeProjectId: null };
}

/**
 * Crea el usuario como invitado y le envía el enlace para crear su contraseña.
 * Quien invita nunca ve ni escribe contraseñas. Todo en una transacción: si el
 * correo no sale, no queda el usuario.
 */
export async function inviteStaff(
  { db, session, mailer, settings, now = new Date() }: MailDeps,
  input: z.infer<typeof inviteStaffSchema>,
): Promise<string> {
  assertRole(session, SUPERADMIN_ONLY);
  const userId = crypto.randomUUID();
  try {
    await db.transaction(async (tx) => {
      await tx.insert(users).values({ id: userId, name: input.name, email: input.email, createdAt: now, updatedAt: now });
      await tx
        .insert(staffMembers)
        .values({ userId, role: input.role, status: "invited", createdAt: now, ...placement(input.role, session.projectId) });
      await recordAudit(tx, session, {
        projectId: session.projectId,
        action: "staff.invited",
        entityType: "staff",
        entityId: userId,
        after: { role: input.role, status: "invited" },
      });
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

/** Un usuario de la administración visible desde el proyecto, o null. */
async function findVisibleStaff(db: Db, projectId: string, userId: string, forUpdate = false) {
  if (!z.uuid().safeParse(userId).success) return null;
  const member = await findStaffMember(db, userId, { forUpdate });
  return member && visibleFrom(projectId)(member) ? member : null;
}

/**
 * Cambia el rol o desactiva/reactiva. Nunca se borra un usuario. Desactivar
 * borra sus sesiones (sale del panel en la siguiente petición), anula sus
 * enlaces pendientes y ya no puede abrir sesiones nuevas.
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
      const current = await findVisibleStaff(tx, session.projectId, userId, true);
      if (!current) throw new UserError("El usuario no existe en este proyecto.");
      const wasActive = current.status !== "disabled";
      // Al reactivarlo vuelve a quedar invitado si aún no ha creado su contraseña.
      const reactivatedStatus: StaffStatus = (await hasPassword(tx, userId)) ? "active" : "invited";
      const before = { role: current.role, status: current.status };
      const after = {
        role: input.role,
        status: input.active ? (wasActive ? current.status : reactivatedStatus) : "disabled",
      } as const;
      if (before.role === after.role && wasActive === input.active) return;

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
      await recordAudit(tx, session, ...entries);

      await tx
        .update(staffMembers)
        .set({
          role: input.role,
          status: after.status,
          ...(before.role !== after.role ? placement(input.role, session.projectId) : {}),
        })
        .where(eq(staffMembers.userId, userId));
      // El rol se lee en cada petición: un cambio de rol rige desde la siguiente.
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
  const user = await findVisibleStaff(db, session.projectId, userId);
  if (!user) throw new UserError("El usuario no existe en este proyecto.");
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
