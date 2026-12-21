import "server-only";

import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { ADMIN_LOGIN_PATH } from "@/config/auth";
import { STAFF_ROLES, type ProjectRole, type StaffRole } from "@/config/roles";
import { getDb } from "@/db/client";
import { findActiveProject, findProject } from "@/server/projects";
import { assertRole, type Session } from "@/server/session";

import {
  activityCookieOptions,
  getActivityConfig,
  isActivityFresh,
  signActivity,
  STAFF_ACTIVITY_COOKIE,
} from "./staff-activity";
import { staffMetadataSchema } from "./staff-claims";
import { createSupabaseServerClient } from "./supabase";

export type StaffSession = Session & { authUserId: string } & (
    /** El superadmin puede no haber elegido aún un proyecto activo. */
    | { role: "superadmin"; projectId: string | null }
    | { role: ProjectRole; projectId: string }
  );

/** Sesión con un proyecto: la que necesita todo lo que no sea gestionar proyectos. */
export type ProjectSession = StaffSession & { projectId: string };

/**
 * Sesión de la administración. Usa `getUser`, que consulta a Supabase en cada
 * petición (no solo el JWT): quitarle el rol a alguien corta el acceso de
 * inmediato. `cache` evita repetirla entre el layout y la página.
 */
export const getStaffSession = cache(async (): Promise<StaffSession | null> => {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.getUser();
  if (error) return null;

  const staff = staffMetadataSchema.safeParse(data.user.app_metadata);
  if (!staff.success) return null;
  // Comprobación definitiva de la inactividad (el proxy, además, cierra la sesión en Supabase).
  const activity = getActivityConfig();
  const lastActivity = (await cookies()).get(STAFF_ACTIVITY_COOKIE)?.value;
  if (!activity || !isActivityFresh(activity, lastActivity, data.user.id, new Date())) return null;
  const db = getDb();
  const base = { authUserId: data.user.id, userName: staff.data.name };

  if (staff.data.role === "superadmin") {
    const activeId = staff.data.active_project_id;
    // Puede trabajar también en un proyecto inactivo, p. ej. mientras lo prepara.
    const project = activeId ? await findProject(db, activeId) : null;
    return {
      ...base,
      role: staff.data.role,
      projectId: project?.id ?? null,
      projectName: project?.name ?? "Sin proyecto activo",
    };
  }

  const project = await findActiveProject(db, staff.data.project_id);
  if (!project) return null;
  return {
    ...base,
    role: staff.data.role,
    projectId: project.id,
    projectName: project.name,
  };
});

/**
 * Para cada página y server action del panel: sin sesión válida, al ingreso.
 * Pasa `allowed` para las acciones que no son para todos los roles.
 */
export async function requireStaffSession(
  allowed: readonly StaffRole[] = STAFF_ROLES,
): Promise<StaffSession> {
  const session = await getStaffSession();
  if (!session) redirect(ADMIN_LOGIN_PATH);
  assertRole(session, allowed);
  return session;
}

/** Para las páginas de un proyecto: sin proyecto activo, a elegir uno. */
export async function requireProjectSession(
  allowed: readonly StaffRole[] = STAFF_ROLES,
): Promise<ProjectSession> {
  const session = await requireStaffSession(allowed);
  if (session.projectId === null) redirect("/admin/proyectos");
  return { ...session, projectId: session.projectId };
}

/**
 * Marca actividad al abrir una sesión del panel (ingreso o nueva contraseña).
 * Después la renueva el proxy en cada petición. Solo en server actions y route handlers.
 */
export async function touchStaffActivity(userId: string): Promise<void> {
  const config = getActivityConfig();
  if (!config) return;
  (await cookies()).set(
    STAFF_ACTIVITY_COOKIE,
    signActivity(config, userId, new Date()),
    activityCookieOptions(config),
  );
}
