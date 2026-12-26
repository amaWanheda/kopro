/**
 * Roles del panel con lectura de casi todo: es el valor por defecto de
 * `requireStaffSession` y `requireProjectSession`. `residente` nunca es uno de
 * ellos, y `portero` tampoco: lo que no lo nombre queda cerrado para él.
 */
export const STAFF_ROLES = ["superadmin", "admin", "consejo", "contador"] as const;

export type StaffRole = (typeof STAFF_ROLES)[number];

/**
 * Todos los roles que ingresan al panel: los de `STAFF_ROLES` y el portero, que
 * solo entra a Portería y a «Mi cuenta». Úsala solo en la base, el ingreso, la
 * gestión de usuarios, el cambio de proyecto, la cuenta y el layout; nunca como
 * permiso de lectura de una sección.
 */
export const LOGIN_ROLES = [...STAFF_ROLES, "portero"] as const;

export type LoginRole = (typeof LOGIN_ROLES)[number];

/** Roles que pertenecen a un proyecto: los que se asignan desde el panel. */
export const PROJECT_ROLES = ["admin", "consejo", "contador", "portero"] as const;

export type ProjectRole = (typeof PROJECT_ROLES)[number];

/** Permisos del panel. Consejo y contador solo leen; el contador además exporta. */
export const WRITE_ROLES = ["superadmin", "admin"] as const satisfies readonly StaffRole[];
export const EXPORT_ROLES = [
  "superadmin",
  "admin",
  "contador",
] as const satisfies readonly StaffRole[];
export const SUPERADMIN_ONLY = ["superadmin"] as const satisfies readonly StaffRole[];

/**
 * Portería: superadmin, admin y portero registran; consejo solo lee (sin el
 * teléfono del residente). El contador no entra: no necesita datos de visitantes.
 */
export const PORTERIA_WRITE_ROLES = ["superadmin", "admin", "portero"] as const satisfies readonly LoginRole[];
export const PORTERIA_READ_ROLES = ["superadmin", "admin", "consejo", "portero"] as const satisfies readonly LoginRole[];

export function hasRole(role: LoginRole, allowed: readonly LoginRole[]): boolean {
  return allowed.includes(role);
}

export const STAFF_ROLE_LABELS: Record<LoginRole, string> = {
  superadmin: "Superadministración",
  admin: "Administración",
  consejo: "Consejo",
  contador: "Contaduría",
  portero: "Portería",
};
