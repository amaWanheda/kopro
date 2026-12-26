import type { LoginRole } from "@/config/roles";
import type { ProjectSession } from "@/server/auth/staff-session";

import { createTestDb, sharedTestDb, type TestDb } from "./mariadb";

export const P1 = "10000000-0000-4000-8000-000000000001";
export const P2 = "10000000-0000-4000-8000-000000000002";
export const ACTOR = "90000000-0000-4000-8000-000000000001";
/** Superadmin: sin filas de acceso, entra a todos los proyectos. */
export const SUPERADMIN = "90000000-0000-4000-8000-000000000002";
export const ACTOR_EMAIL = "ana@demo.test";

/** Dos proyectos con los mismos números de lote, para probar el aislamiento. */
async function seedPanel(testDb: TestDb) {
  const { sql } = testDb;
  // Usuarios del panel (sin contraseña): ACTOR es Ana, admin de P1, autora de los registros.
  await sql.exec(`
    insert into projects (id, name, nit) values ('${P1}', 'Uno', '900000001'), ('${P2}', 'Dos', '900000002');
    insert into users (id, name, email) values
      ('${ACTOR}', 'Ana', '${ACTOR_EMAIL}'), ('${SUPERADMIN}', 'Sara', 'sara@demo.test');
    insert into staff_members (user_id, role, status) values
      ('${ACTOR}', 'admin', 'active'), ('${SUPERADMIN}', 'superadmin', 'active');
    insert into staff_project_access (user_id, project_id) values ('${ACTOR}', '${P1}');
    insert into lots (id, project_id, block_number, lot_number, area_m2, location, status) values
      ('20000000-0000-4000-8000-000000000001', '${P1}', '4', '12', 120.50, 'corner', 'sold'),
      ('20000000-0000-4000-8000-000000000002', '${P1}', '10', '2', 80, 'middle', 'available'),
      ('20000000-0000-4000-8000-000000000003', '${P1}', '4', '2', 100.10, 'middle', 'available'),
      ('20000000-0000-4000-8000-000000000009', '${P2}', '4', '12', 999, 'corner', 'available');
  `);
  // Según la versión de MariaDB, el JSON de una consulta cruda llega como objeto o como texto.
  const parse = (value: unknown) =>
    (typeof value === "string" ? JSON.parse(value) : value) as Record<string, unknown> | null;
  const audit = async () =>
    (
      await sql.query<{
        project_id: string;
        action: string;
        entity_id: string;
        actor_user_id: string;
        before: unknown;
        after: unknown;
      }>(`select * from audit_log order by created_at, action`)
    ).rows.map((row) => ({ ...row, before: parse(row.before), after: parse(row.after) }));
  return { ...testDb, audit };
}

export async function createPanelDb() {
  return seedPanel(await createTestDb());
}

export type PanelDb = Awaited<ReturnType<typeof createPanelDb>>;

/** Como `sharedTestDb`: una base por archivo; `fresh()` la vacía y siembra los dos proyectos. */
export function sharedPanelDb(): { fresh(): Promise<PanelDb> } {
  const shared = sharedTestDb();
  return { fresh: async () => seedPanel(await shared.fresh()) };
}

export const LOT_1 = "20000000-0000-4000-8000-000000000001";
export const LOT_OTHER_PROJECT = "20000000-0000-4000-8000-000000000009";

export function panelSession(role: LoginRole, projectId: string = P1): ProjectSession {
  return {
    authUserId: ACTOR,
    userName: "Ana",
    role,
    projectId,
    projectName: "Uno",
  };
}
