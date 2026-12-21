import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { STAFF_ROLES } from "@/config/roles";
import { auditLog } from "@/db/schema";
import { staffEmailSchema } from "@/lib/validation/login";
import { UserError } from "@/server/errors";
import { findActiveProject } from "@/server/projects";

import { AuthProviderError } from "./supabase";
import type { Db } from "./types";

export const createStaffSchema = z
  .object({
    email: staffEmailSchema,
    name: z.string("Falta el nombre.").trim().min(1, "Falta el nombre.").max(80),
    role: z.enum(STAFF_ROLES, `El rol debe ser uno de: ${STAFF_ROLES.join(", ")}.`),
    projectId: z.uuid("El proyecto debe ser un id (uuid).").nullable(),
    password: z
      .string()
      .min(12, "La contraseña debe tener al menos 12 caracteres.")
      .max(72, "La contraseña debe tener máximo 72 caracteres."),
  })
  .refine((v) => (v.role === "superadmin") === (v.projectId === null), {
    message: "El superadmin va sin proyecto; los demás roles lo necesitan.",
    path: ["projectId"],
  });

/**
 * Crea un usuario de la administración. `actorUserId` es quien lo crea desde el
 * panel (que ya comprobó sus permisos); sin él, se registra como el sistema (terminal).
 */
export async function createStaffUser(
  deps: { db: Db; admin: SupabaseClient },
  input: z.infer<typeof createStaffSchema>,
  actorUserId: string | null = null,
): Promise<string> {
  if (input.projectId !== null && !(await findActiveProject(deps.db, input.projectId))) {
    throw new UserError("El proyecto no existe o está inactivo.");
  }

  const { data, error } = await deps.admin.auth.admin.createUser({
    email: input.email,
    password: input.password,
    email_confirm: true,
    app_metadata: { role: input.role, project_id: input.projectId, name: input.name },
  });
  if (error?.code === "email_exists") {
    throw new UserError("No se pudo crear el usuario con ese correo. Usa otro.", "email");
  }
  if (error) throw new AuthProviderError("createUser", error);

  try {
    await deps.db.insert(auditLog).values({
      projectId: input.projectId,
      actorType: actorUserId ? "user" : "system",
      actorUserId,
      action: "staff.created",
      entityType: "staff",
      entityId: data.user.id,
      after: { role: input.role },
    });
  } catch (cause) {
    // Sin rastro en la bitácora no se deja el usuario creado.
    const { error: undoError } = await deps.admin.auth.admin.deleteUser(data.user.id);
    if (undoError) {
      throw new Error(`Falló la bitácora y no se pudo deshacer: borra el usuario ${data.user.id}.`, {
        cause,
      });
    }
    throw cause;
  }
  return data.user.id;
}
