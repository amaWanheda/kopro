import type { StaffRole } from "@/config/roles";
import type { ProjectSession } from "@/server/auth/staff-session";

import { createTestDb } from "./pglite";

export const P1 = "10000000-0000-4000-8000-000000000001";
export const P2 = "10000000-0000-4000-8000-000000000002";
export const ACTOR = "90000000-0000-4000-8000-000000000001";

/** Dos proyectos con los mismos números de lote, para probar el aislamiento. */
export async function createPanelDb() {
  const { pg, db } = await createTestDb();
  await pg.exec(`
    insert into auth.users (id, email, raw_app_meta_data) values
      ('${ACTOR}', 'ana@demo.co', '{"role":"admin","project_id":"${P1}","name":"Ana"}');
    insert into projects (id, name, nit) values ('${P1}', 'Uno', '900000001'), ('${P2}', 'Dos', '900000002');
    insert into lots (id, project_id, block_number, lot_number, area_m2, location, status) values
      ('20000000-0000-4000-8000-000000000001', '${P1}', '4', '12', 120.50, 'corner', 'sold'),
      ('20000000-0000-4000-8000-000000000002', '${P1}', '10', '2', 80, 'middle', 'available'),
      ('20000000-0000-4000-8000-000000000003', '${P1}', '4', '2', 100.10, 'middle', 'available'),
      ('20000000-0000-4000-8000-000000000009', '${P2}', '4', '12', 999, 'corner', 'available');
  `);
  const audit = async () =>
    (
      await pg.query<{
        project_id: string;
        action: string;
        entity_id: string;
        actor_user_id: string;
        before: Record<string, unknown> | null;
        after: Record<string, unknown> | null;
      }>(`select * from audit_log order by created_at, action`)
    ).rows;
  return { pg, db, audit };
}

export const LOT_1 = "20000000-0000-4000-8000-000000000001";
export const LOT_OTHER_PROJECT = "20000000-0000-4000-8000-000000000009";

export function panelSession(role: StaffRole, projectId: string = P1): ProjectSession {
  return {
    authUserId: ACTOR,
    userName: "Ana",
    role,
    projectId,
    projectName: "Uno",
  };
}
