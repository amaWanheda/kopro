import "server-only";

import type { StaffRole } from "@/config/roles";

export type Role = StaffRole | "residente";

export type Session = {
  userName: string;
  role: Role;
  /** Siempre viene de la sesión, nunca del cliente. Null solo para superadmin. */
  projectId: string | null;
  projectName: string;
};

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
