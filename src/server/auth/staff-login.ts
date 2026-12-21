import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { auditLog } from "@/db/schema";
import { findActiveProject } from "@/server/projects";

import { releaseAttempt, reserveAttempt, type LoginDeps } from "./login-attempts";
import { staffMetadataSchema } from "./staff-claims";

/**
 * Ingreso de la administración con correo y contraseña. Devuelve false ante
 * cualquier fallo, sin decir cuál. Si las credenciales son válidas pero el
 * usuario no es de la administración, cierra la sesión que abrió Supabase.
 */
export async function loginStaff(
  deps: LoginDeps,
  supabase: SupabaseClient,
  input: { email: string; password: string },
  ip: string,
): Promise<boolean> {
  const attempt = await reserveAttempt(deps, [
    { scope: "staff_ip", value: ip },
    { scope: "staff_user", value: input.email },
  ]);
  if (!attempt) return false;

  const { data, error } = await supabase.auth.signInWithPassword(input);
  if (error) return false;

  let accepted = false;
  try {
    const staff = staffMetadataSchema.safeParse(data.user.app_metadata);
    if (!staff.success) return false;
    const { role, project_id: projectId } = staff.data;
    if (projectId !== null && !(await findActiveProject(deps.db, projectId))) return false;

    await deps.db.insert(auditLog).values({
      projectId,
      actorType: "user",
      actorUserId: data.user.id,
      action: "auth.login",
      entityType: "staff",
      entityId: data.user.id,
      after: { role },
      createdAt: deps.now(),
    });
    await releaseAttempt(deps, attempt);
    accepted = true;
    return true;
  } finally {
    if (!accepted) await supabase.auth.signOut({ scope: "local" });
  }
}
