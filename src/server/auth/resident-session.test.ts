import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createTestDb } from "@/test/pglite";

import { getResidentSession } from "./resident-session";
import type { Db } from "./types";

const state = vi.hoisted(() => ({ db: null as unknown, claims: null as unknown }));

vi.mock("@/db/client", () => ({ getDb: () => state.db }));
vi.mock("./supabase", () => ({
  createSupabaseServerClient: async () => ({
    auth: { getClaims: async () => ({ data: { claims: state.claims }, error: null }) },
  }),
}));

const C1 = "10000000-0000-4000-8000-000000000001";
const C2 = "10000000-0000-4000-8000-000000000002";
const U1 = "20000000-0000-4000-8000-000000000001";
const U2 = "20000000-0000-4000-8000-000000000002";
const R1 = "30000000-0000-4000-8000-000000000001";
const R2 = "30000000-0000-4000-8000-000000000002";
const AUTH1 = "90000000-0000-4000-8000-000000000001";
const AUTH2 = "90000000-0000-4000-8000-000000000002";
const HASH = "a".repeat(64);

let pg: PGlite;
let db: Db;

const claims = (sub: string, projectId: string | undefined, lotId: string) => ({
  sub,
  app_metadata: { role: "residente", project_id: projectId, lot_id: lotId },
});

beforeEach(async () => {
  ({ pg, db } = await createTestDb());
  state.db = db;
  // La misma persona (cédula) en la misma manzana y lote de dos proyectos.
  await pg.exec(`
    insert into auth.users (id) values ('${AUTH1}'), ('${AUTH2}');
    insert into projects (id, name, nit) values ('${C1}', 'Proyecto A', '900123456'), ('${C2}', 'Proyecto B', '900654321');
    insert into lots (id, project_id, block_number, lot_number, area_m2, location) values ('${U1}', '${C1}', '4', '12', 100, 'middle'), ('${U2}', '${C2}', '4', '12', 100, 'middle');
    insert into residents (id, project_id, auth_user_id, full_name, document_hash, document_last4, phone) values
      ('${R1}', '${C1}', '${AUTH1}', 'Pedro Ruiz', '${HASH}', '0111', '+573007654321'),
      ('${R2}', '${C2}', '${AUTH2}', 'Pedro Ruiz', '${HASH}', '0111', '+573007654321');
    insert into lot_residents (project_id, lot_id, resident_id, relation) values
      ('${C1}', '${U1}', '${R1}', 'owner'), ('${C2}', '${U2}', '${R2}', 'owner');
  `);
});

describe("getResidentSession", () => {
  it("abre la sesión solo en el proyecto con el que ingresó", async () => {
    state.claims = claims(AUTH1, C1, U1);
    expect(await getResidentSession()).toMatchObject({ projectId: C1, residentId: R1, lotId: U1 });
    state.claims = claims(AUTH2, C2, U2);
    expect(await getResidentSession()).toMatchObject({ projectId: C2, residentId: R2, lotId: U2 });
  });

  it("rechaza una sesión cuyo proyecto no corresponde o falta", async () => {
    state.claims = claims(AUTH1, C2, U1);
    expect(await getResidentSession()).toBeNull();
    state.claims = claims(AUTH1, C2, U2);
    expect(await getResidentSession()).toBeNull();
    state.claims = claims(AUTH1, undefined, U1);
    expect(await getResidentSession()).toBeNull();
  });

  it("no acepta la sesión de un usuario de la administración", async () => {
    state.claims = { sub: AUTH1, app_metadata: { role: "admin", project_id: C1, lot_id: U1 } };
    expect(await getResidentSession()).toBeNull();
  });

  it("corta el acceso al desactivar el proyecto", async () => {
    state.claims = claims(AUTH1, C1, U1);
    await pg.exec(`update projects set status = 'inactive' where id = '${C1}'`);
    expect(await getResidentSession()).toBeNull();
  });
});
