import "server-only";

import { cache } from "react";
import { io } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { ADMIN_LOGIN_PATH } from "@/config/auth";
import { type LoginRole, STAFF_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { findProject } from "@/server/projects";
import { assertRole, type Session } from "@/server/session";

import { getAuth } from "./staff-auth";
import { findStaffMember, listActiveProjectAccess } from "./staff-members";
import type { Db } from "./types";

/**
 * Sesión del panel. `projectId` es null mientras no haya proyecto elegido: el
 * superadmin sin proyecto activo, o quien tiene varios y aún no eligió.
 */
export type StaffSession = Session & { authUserId: string; role: LoginRole; projectId: string | null };

/** Sesión con un proyecto: la que necesita todo lo que no sea gestionar proyectos. */
export type ProjectSession = StaffSession & { projectId: string };

/** Para la pantalla de elegir proyecto. */
export const NO_ACTIVE_PROJECT = "Sin proyecto activo";

/**
 * Arma la sesión del panel para el usuario de una sesión de Better Auth válida.
 * El rol, los accesos y el estado se leen en la base en cada petición:
 * desactivar a alguien, cambiarle el rol o quitarle un proyecto rige de
 * inmediato. El proyecto activo guardado es solo una preferencia: se usa si el
 * usuario aún tiene acceso y el proyecto está activo.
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
      projectName: project?.name ?? NO_ACTIVE_PROJECT,
    };
  }

  const available = await listActiveProjectAccess(db, member.userId);
  if (available.length === 0) return null;
  // Con uno solo entra directo; con varios, al último que eligió o a elegir.
  const project =
    available.length === 1 ? available[0] : available.find((p) => p.id === member.activeProjectId);
  return {
    ...base,
    role: member.role,
    projectId: project?.id ?? null,
    projectName: project?.name ?? NO_ACTIVE_PROJECT,
  };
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
 * Pasa `allowed` para las acciones que no son para todos los roles. Por defecto,
 * `STAFF_ROLES`: el portero queda fuera salvo donde se le nombre (`LOGIN_ROLES`
 * o los roles de Portería).
 */
export async function requireStaffSession(
  allowed: readonly LoginRole[] = STAFF_ROLES,
): Promise<StaffSession> {
  const session = await getStaffSession();
  if (!session) redirect(ADMIN_LOGIN_PATH);
  assertRole(session, allowed);
  return session;
}

/**
 * A dónde va quien aún no tiene proyecto activo: el superadmin, a la lista de
 * proyectos; los demás, al inicio, donde eligen entre los suyos.
 */
export function chooseProjectPath(session: StaffSession): "/admin/proyectos" | "/admin" {
  return session.role === "superadmin" ? "/admin/proyectos" : "/admin";
}

/** Para las páginas de un proyecto: sin proyecto activo, a elegir uno. */
export async function requireProjectSession(
  allowed: readonly LoginRole[] = STAFF_ROLES,
): Promise<ProjectSession> {
  const session = await requireStaffSession(allowed);
  if (session.projectId === null) redirect(chooseProjectPath(session));
  return { ...session, projectId: session.projectId };
}
