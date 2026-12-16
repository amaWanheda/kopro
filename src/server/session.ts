import "server-only";

import type { ModuleKey } from "@/config/modules";

export type Role = "superadmin" | "admin" | "consejo" | "contador" | "residente";
export type StaffRole = Exclude<Role, "residente">;

export type Session = {
  userName: string;
  role: Role;
  /** Siempre viene de la sesión, nunca del cliente. */
  conjuntoId: string;
  conjuntoName: string;
  enabledModules: readonly ModuleKey[];
};

/**
 * PENDIENTE: el ingreso de la administración (admin, consejo, contador) aún
 * no existe. Mientras tanto el panel usa esta sesión de demostración.
 * El residente ya tiene sesión real: ver `src/server/auth/resident-session.ts`.
 */
export async function getSession(role: StaffRole = "admin"): Promise<Session> {
  return {
    userName: "Carolina",
    role,
    conjuntoId: "demo",
    conjuntoName: "Conjunto Residencial Demo",
    enabledModules: ["payments"],
  };
}

export class ForbiddenError extends Error {
  constructor() {
    super("No tienes permiso para esta acción.");
    this.name = "ForbiddenError";
  }
}

/** Úsalo al inicio de cada server action y route handler. */
export function assertRole(session: Session, allowed: readonly Role[]): void {
  if (!allowed.includes(session.role)) throw new ForbiddenError();
}
