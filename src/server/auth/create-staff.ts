import "server-only";

import { hashPassword } from "better-auth/crypto";
import { z } from "zod";

import { LOGIN_ROLES } from "@/config/roles";
import { staffMembers, staffProjectAccess, users } from "@/db/schema";
import { staffEmailSchema } from "@/lib/validation/login";
import { passwordDiffersFromEmail, passwordSchema } from "@/lib/validation/password";
import { recordAudit, recordSystemAudit } from "@/server/audit";
import { uniqueViolation, UserError } from "@/server/errors";
import { findActiveProject } from "@/server/projects";
import { assertAssignableRole } from "@/server/staff-roles";

import { upsertPasswordHash } from "./staff-members";
import type { Db } from "./types";

export const createStaffSchema = z
  .object({
    email: staffEmailSchema,
    name: z.string("Falta el nombre.").trim().min(1, "Falta el nombre.").max(80),
    role: z.enum(LOGIN_ROLES, `El rol debe ser uno de: ${LOGIN_ROLES.join(", ")}.`),
    projectIds: z
      .array(z.uuid("Cada proyecto debe ser un id (uuid)."))
      .transform((ids) => [...new Set(ids)]),
    password: passwordSchema,
  })
  .refine((v) => (v.role === "superadmin") === (v.projectIds.length === 0), {
    message: "El superadmin va sin proyecto; los demás roles necesitan al menos uno.",
    path: ["projectIds"],
  })
  .refine((v) => passwordDiffersFromEmail(v.password, v.email), {
    message: "La contraseña no puede ser el correo.",
    path: ["password"],
  });

/**
 * Crea un usuario activo de la administración con su contraseña, desde la
 * terminal (`pnpm admin:create`), para quien la escribe: el primer superadmin o
 * uno de prueba. Desde el panel los usuarios se invitan y crean su contraseña.
 * `actorUserId` null: se registra como el sistema.
 */
export async function createStaffUser(
  deps: { db: Db; now?: Date },
  input: z.infer<typeof createStaffSchema>,
  actorUserId: string | null = null,
): Promise<string> {
  assertAssignableRole(input.role);
  for (const projectId of input.projectIds) {
    if (!(await findActiveProject(deps.db, projectId))) {
      throw new UserError("Uno de los proyectos no existe o está inactivo.");
    }
  }
  const now = deps.now ?? new Date();
  const userId = crypto.randomUUID();
  const hash = await hashPassword(input.password);
  try {
    await deps.db.transaction(async (tx) => {
      await tx
        .insert(users)
        .values({ id: userId, name: input.name, email: input.email, emailVerified: true, createdAt: now, updatedAt: now });
      await upsertPasswordHash(tx, userId, hash, now);
      await tx.insert(staffMembers).values({ userId, role: input.role, status: "active", createdAt: now });
      if (input.projectIds.length > 0) {
        await tx
          .insert(staffProjectAccess)
          .values(input.projectIds.map((projectId) => ({ userId, projectId, createdAt: now })));
      }
      const entries = [
        {
          projectId: input.projectIds[0] ?? null,
          action: "staff.created",
          entityType: "staff",
          entityId: userId,
          after: { role: input.role },
        } as const,
        ...input.projectIds.map(
          (projectId) =>
            ({
              projectId,
              action: "staff.project_access_added",
              entityType: "staff",
              entityId: userId,
              after: { projectId },
            }) as const,
        ),
      ];
      if (actorUserId) await recordAudit(tx, { authUserId: actorUserId }, ...entries);
      else await recordSystemAudit(tx, ...entries);
    });
  } catch (error) {
    if (uniqueViolation(error) === "users_email_unique") {
      throw new UserError("No se pudo crear el usuario con ese correo. Usa otro.", "email");
    }
    throw error;
  }
  return userId;
}
