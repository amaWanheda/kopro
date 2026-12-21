import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { and, count, eq, inArray, or, sql } from "drizzle-orm";
import { jsonb, pgSchema, text, uuid } from "drizzle-orm/pg-core";
import { z } from "zod";

import { STAFF_ROLES, SUPERADMIN_ONLY, type StaffRole } from "@/config/roles";
import { staffEmailSchema } from "@/lib/validation/login";

import { recordAudit, type AuditEntry } from "./audit";
import type { ProjectSession } from "./auth/staff-session";
import { AuthProviderError } from "./auth/supabase";
import type { Db } from "./auth/types";
import { UserError } from "./errors";
import { assertRole } from "./session";

/**
 * Los usuarios del panel viven en Supabase Auth: el rol, el proyecto y el
 * estado están en `app_metadata` (solo lo escribe el servidor). Esta tabla es de
 * Supabase, así que no se exporta con el esquema (Drizzle no debe migrarla).
 */
const authUsers = pgSchema("auth").table("users", {
  id: uuid("id").primaryKey(),
  email: text("email"),
  metadata: jsonb("raw_app_meta_data"),
});

const metadataSchema = z.object({
  role: z.enum(STAFF_ROLES),
  name: z.string(),
  project_id: z.uuid().nullish(),
  disabled: z.boolean().optional(),
  /** Invitado que aún no ha creado su contraseña. */
  invitation_pending: z.boolean().optional(),
});

export const STAFF_STATUSES = ["active", "invited", "disabled"] as const;
export type StaffStatus = (typeof STAFF_STATUSES)[number];

export type StaffRow = {
  id: string;
  name: string;
  email: string;
  role: StaffRole;
  status: StaffStatus;
  /** Proyecto fijo; null para el superadmin, que no pertenece a ninguno. */
  projectId: string | null;
};

/** Bloqueo indefinido en Supabase Auth: no puede ingresar ni refrescar su sesión. */
const BAN_FOREVER = "876000h";

const role = sql<string>`${authUsers.metadata} ->> 'role'`;
const projectOf = sql<string>`${authUsers.metadata} ->> 'project_id'`;
const flag = (key: "disabled" | "invitation_pending") =>
  sql`coalesce((${authUsers.metadata} ->> ${key})::boolean, false)`;

function toRow(row: { id: string; email: string | null; metadata: unknown }): StaffRow[] {
  const parsed = metadataSchema.safeParse(row.metadata);
  if (!parsed.success) return [];
  const { name, role, disabled, invitation_pending, project_id } = parsed.data;
  const status: StaffStatus = disabled ? "disabled" : invitation_pending ? "invited" : "active";
  return [{ id: row.id, email: row.email ?? "", name, role, status, projectId: project_id ?? null }];
}

/**
 * Usuarios que se ven desde un proyecto: los suyos y los superadmin (que son de
 * todos). Nunca los de otro proyecto ni los residentes.
 */
async function selectStaff(db: Db, projectId: string, userId?: string): Promise<StaffRow[]> {
  const rows = await db
    .select()
    .from(authUsers)
    .where(
      and(
        inArray(role, [...STAFF_ROLES]),
        or(eq(projectOf, projectId), eq(role, "superadmin")),
        userId ? eq(authUsers.id, userId) : undefined,
      ),
    )
    .orderBy(sql`lower(${authUsers.metadata} ->> 'name')`, authUsers.id);
  return rows.flatMap(toRow);
}

/** Superadmin activos (ni desactivados ni con la invitación pendiente). */
async function countActiveSuperadmins(db: Db): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(authUsers)
    .where(and(eq(role, "superadmin"), sql`not ${flag("disabled")}`, sql`not ${flag("invitation_pending")}`));
  return row?.total ?? 0;
}

/**
 * Usuario de la administración al que se le puede enviar un enlace para fijar
 * la contraseña: activo o invitado, nunca desactivado ni residente.
 */
export async function findStaffForPasswordReset(
  db: Db,
  email: string,
): Promise<{ id: string; projectId: string | null } | null> {
  const rows = await db
    .select()
    .from(authUsers)
    .where(and(sql`lower(${authUsers.email}) = ${email.toLowerCase()}`, inArray(role, [...STAFF_ROLES])))
    .limit(1);
  const [user] = rows.flatMap(toRow);
  return user && user.status !== "disabled" ? { id: user.id, projectId: user.projectId } : null;
}

export async function listStaff(db: Db, session: ProjectSession): Promise<StaffRow[]> {
  assertRole(session, SUPERADMIN_ONLY);
  return selectStaff(db, session.projectId);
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

type Deps = { db: Db; admin: SupabaseClient; session: ProjectSession };

/** El superadmin no tiene proyecto fijo; los demás quedan en el de la sesión. */
function placement(role: StaffRole, projectId: string) {
  return role === "superadmin"
    ? { project_id: null }
    : { project_id: projectId, active_project_id: null };
}

/**
 * Supabase envía la invitación y el usuario crea su contraseña en
 * `/restablecer`. Quien invita nunca ve ni escribe contraseñas.
 */
export async function inviteStaff(
  { db, admin, session, redirectTo }: Deps & { redirectTo: string },
  input: z.infer<typeof inviteStaffSchema>,
): Promise<string> {
  assertRole(session, SUPERADMIN_ONLY);
  const { data, error } = await admin.auth.admin.inviteUserByEmail(input.email, { redirectTo });
  if (error?.code === "email_exists") {
    throw new UserError("No se pudo invitar a ese correo: ya tiene un usuario.", "email");
  }
  if (error) throw new AuthProviderError("inviteUserByEmail", error);
  const userId = data.user.id;

  try {
    const { error: metaError } = await admin.auth.admin.updateUserById(userId, {
      app_metadata: {
        role: input.role,
        name: input.name,
        invitation_pending: true,
        ...placement(input.role, session.projectId),
      },
    });
    if (metaError) throw new AuthProviderError("updateUserById", metaError);
    await recordAudit(db, session, {
      projectId: session.projectId,
      action: "staff.invited",
      entityType: "staff",
      entityId: userId,
      after: { role: input.role, status: "invited" },
    });
  } catch (cause) {
    // Sin rol o sin rastro en la bitácora no se deja el usuario: el enlace ya enviado no servirá.
    const { error: undoError } = await admin.auth.admin.deleteUser(userId);
    if (undoError) {
      throw new Error(`Falló la invitación y no se pudo deshacer: borra el usuario ${userId}.`, { cause });
    }
    throw cause;
  }
  return userId;
}

/**
 * Cambia el rol o desactiva/reactiva. Nunca se borra un usuario. Desactivar lo
 * bloquea en Supabase Auth (no puede ingresar ni refrescar sus sesiones) y el
 * panel lo rechaza en la siguiente petición, porque `getStaffSession` lee el
 * usuario en Supabase cada vez.
 */
export async function updateStaff(
  { db, admin, session }: Deps,
  userId: string,
  input: z.infer<typeof updateStaffSchema>,
): Promise<void> {
  assertRole(session, SUPERADMIN_ONLY);
  if (userId === session.authUserId) {
    throw new UserError("No puedes cambiar tu propio rol ni desactivarte.");
  }

  await db.transaction(async (tx) => {
    // Un solo cambio de usuarios a la vez: dos superadmin no pueden desactivarse en paralelo.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('staff_superadmins', 0))`);
    const [current] = await selectStaff(tx, session.projectId, userId);
    if (!current) throw new UserError("El usuario no existe en este proyecto.");
    // Un invitado se puede desactivar; al reactivarlo vuelve a quedar invitado.
    const wasActive = current.status !== "disabled";
    const before = { role: current.role, status: current.status };
    const after = {
      role: input.role,
      status: input.active ? (current.status === "disabled" ? "active" : current.status) : "disabled",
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
    // Primero la bitácora: si Supabase falla, la transacción la deshace.
    await recordAudit(tx, session, ...entries);

    const { error } = await admin.auth.admin.updateUserById(userId, {
      app_metadata: {
        role: input.role,
        disabled: !input.active,
        ...(before.role !== after.role ? placement(input.role, session.projectId) : {}),
      },
      ...(wasActive !== input.active ? { ban_duration: input.active ? "none" : BAN_FOREVER } : {}),
    });
    if (error) throw new AuthProviderError("updateUserById", error);
  });
}

/** Envía al usuario el enlace para fijar una nueva contraseña. */
export async function sendStaffPasswordReset(
  { db, session, sendResetLink }: Omit<Deps, "admin"> & { sendResetLink: (email: string) => Promise<void> },
  userId: string,
): Promise<void> {
  assertRole(session, SUPERADMIN_ONLY);
  const [user] = await selectStaff(db, session.projectId, userId);
  if (!user) throw new UserError("El usuario no existe en este proyecto.");
  if (user.status === "disabled") {
    throw new UserError("Reactiva al usuario antes de enviarle el enlace.");
  }
  await db.transaction(async (tx) => {
    await recordAudit(tx, session, {
      projectId: session.projectId,
      action: "staff.password_reset_sent",
      entityType: "staff",
      entityId: userId,
      after: { role: user.role },
    });
    await sendResetLink(user.email);
  });
}
