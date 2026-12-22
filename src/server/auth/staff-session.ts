import "server-only";

import { cache } from "react";
import { io } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { ADMIN_LOGIN_PATH } from "@/config/auth";
import { STAFF_ROLES, type ProjectRole, type StaffRole } from "@/config/roles";
import { getDb } from "@/db/client";
import { findActiveProject, findProject } from "@/server/projects";
import { assertRole, type Session } from "@/server/session";

import { getAuth } from "./staff-auth";
import { findStaffMember } from "./staff-members";
import type { Db } from "./types";

export type StaffSession = Session & { authUserId: string } & (
    /** El superadmin puede no haber elegido aún un proyecto activo. */
    | { role: "superadmin"; projectId: string | null }
    | { role: ProjectRole; projectId: string }
  );

/** Sesión con un proyecto: la que necesita todo lo que no sea gestionar proyectos. */
export type ProjectSession = StaffSession & { projectId: string };

/**
 * Arma la sesión del panel para el usuario de una sesión de Better Auth válida.
 * El rol, el proyecto y el estado se leen en `staff_members` en cada petición:
 * desactivar a alguien o cambiarle el rol rige de inmediato.
 */
export async function loadStaffSession(db: Db, userId: string): Promise<StaffSession | null> {
  const member = await findStaffMember(db, userId);
  if (!member || member.status !== "active") return null;
  const base = { authUserId: member.userId, userName: member.name };

  if (member.role === "superadmin") {
    // Puede trabajar también en un proyecto inactivo, p. ej. mientras lo prepara.
    const project = member.activeProjectId ? await findProject(db, member.activeProjectId) : null;
    return {
      ...base,
      role: member.role,
      projectId: project?.id ?? null,
      projectName: project?.name ?? "Sin proyecto activo",
    };
  }

  if (!member.projectId) return null;
  const project = await findActiveProject(db, member.projectId);
  if (!project) return null;
  return { ...base, role: member.role, projectId: project.id, projectName: project.name };
}

/**
 * Sesión de la administración. Better Auth la busca en la base en cada petición
 * (sin caché en cookie) y la vence por inactividad. `cache` evita repetirla
 * entre el layout y la página.
 */
export const getStaffSession = cache(async (): Promise<StaffSession | null> => {
  // Primero las cookies: así el prerender se detiene aquí y no exige la configuración.
  // `cookies()` y no el encabezado de la petición: dentro de una server action que
  // acaba de cambiar la sesión (cambio de contraseña), el encabezado aún trae la
  // cookie anterior, ya revocada, y la página se volvería a pintar sin sesión.
  const cookieHeader = (await cookies()).toString();
  // Better Auth lee la hora para saber si la sesión venció: solo al atender la petición.
  await io();
  const result = await getAuth().api.getSession({ headers: new Headers({ cookie: cookieHeader }) });
  if (!result) return null;
  return loadStaffSession(getDb(), result.user.id);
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
