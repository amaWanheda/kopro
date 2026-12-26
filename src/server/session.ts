import "server-only";

import type { LoginRole } from "@/config/roles";
import { FORBIDDEN_DIGEST } from "@/lib/forbidden";

export type Role = LoginRole | "residente";

export type Session = {
  userName: string;
  role: Role;
  /** Siempre viene de la sesión, nunca del cliente. Null mientras no haya proyecto elegido. */
  projectId: string | null;
  projectName: string;
};

export class ForbiddenError extends Error {
  /** Lo conserva Next.js hasta el error.tsx del panel (ver `FORBIDDEN_DIGEST`). */
  readonly digest = FORBIDDEN_DIGEST;

  constructor() {
    super("No tienes permiso para esta acción.");
    this.name = "ForbiddenError";
  }
}

/** Úsalo al inicio de cada server action y route handler. */
export function assertRole(session: Session, allowed: readonly Role[]): void {
  if (!allowed.includes(session.role)) throw new ForbiddenError();
}
