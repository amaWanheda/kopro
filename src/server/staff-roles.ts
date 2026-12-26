import "server-only";

import { LOGIN_ROLES, type LoginRole } from "@/config/roles";

import { UserError } from "./errors";
import { isSectionOpen } from "./section-open";

/**
 * Roles que hoy se pueden asignar a un usuario de la administración: el portero
 * solo mientras la sección Portería esté abierta (`isSectionOpen`). Con ella
 * bloqueada el rol no aparece en Usuarios y el servidor (panel y `pnpm
 * admin:create`) lo rechaza. Sin dependencias de Next.js.
 */
export function assignableRoles(): LoginRole[] {
  return LOGIN_ROLES.filter((role) => role !== "portero" || isSectionOpen("porteria"));
}

/** Rechaza un rol que no se puede asignar hoy. `current`: el que ya tenía (conservarlo no es asignarlo). */
export function assertAssignableRole(role: LoginRole, current?: LoginRole): void {
  if (role !== current && !assignableRoles().includes(role)) throw new UserError("Elige el rol.", "role");
}
