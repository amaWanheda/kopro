/** Roles del panel de administración. `residente` nunca es uno de ellos. */
export const STAFF_ROLES = ["superadmin", "admin", "consejo", "contador"] as const;

export type StaffRole = (typeof STAFF_ROLES)[number];

/** Roles que pertenecen a un proyecto: los que se asignan desde el panel. */
export const PROJECT_ROLES = ["admin", "consejo", "contador"] as const;

export type ProjectRole = (typeof PROJECT_ROLES)[number];

/** Permisos del panel. Consejo y contador solo leen; el contador además exporta. */
export const WRITE_ROLES = ["superadmin", "admin"] as const satisfies readonly StaffRole[];
export const EXPORT_ROLES = [
  "superadmin",
  "admin",
  "contador",
] as const satisfies readonly StaffRole[];
export const SUPERADMIN_ONLY = ["superadmin"] as const satisfies readonly StaffRole[];

export function hasRole(role: StaffRole, allowed: readonly StaffRole[]): boolean {
  return allowed.includes(role);
}

export const STAFF_ROLE_LABELS: Record<StaffRole, string> = {
  superadmin: "Superadministración",
  admin: "Administración",
  consejo: "Consejo",
  contador: "Contaduría",
};
