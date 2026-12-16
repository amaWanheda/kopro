import "server-only";

import { isModuleEnabled, LOCKED_MESSAGE, type ModuleKey } from "@/config/modules";

import type { Session } from "./session";

export class ModuleLockedError extends Error {
  constructor(public readonly module: ModuleKey) {
    super(LOCKED_MESSAGE);
    this.name = "ModuleLockedError";
  }
}

/**
 * Úsalo al inicio de cada server action y route handler de un módulo.
 * La UI bloqueada no basta: la protección real es esta.
 */
export function assertModuleEnabled(session: Session, module: ModuleKey): void {
  if (!isModuleEnabled(session.enabledModules, module)) {
    throw new ModuleLockedError(module);
  }
}
