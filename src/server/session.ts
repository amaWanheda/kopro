import "server-only";

import type { ModuleKey } from "@/config/modules";

export type Role = "superadmin" | "admin" | "consejo" | "contador" | "residente";

export type Session = {
  userName: string;
  role: Role;
  /** Siempre viene de la sesión, nunca del cliente. */
  conjuntoId: string;
  conjuntoName: string;
  enabledModules: readonly ModuleKey[];
};

/**
 * PENDIENTE: la autenticación está por definir (Better Auth o Supabase Auth).
 * Mientras tanto devuelve una sesión de demostración para poder navegar la UI.
 * Cuando se elija el proveedor, esta función debe leer la sesión real y
 * cargar los módulos del conjunto desde la base de datos.
 */
export async function getSession(role: Role = "admin"): Promise<Session> {
  return {
    userName: role === "residente" ? "Laura" : "Carolina",
    role,
    conjuntoId: "demo",
    conjuntoName: "Conjunto Residencial Demo",
    enabledModules: ["payments"],
  };
}
