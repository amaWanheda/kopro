import type { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it } from "vitest";

import { createFakeAuth } from "@/test/fake-auth";
import { createTestDb } from "@/test/pglite";

import type { LoginDeps } from "./login-attempts";
import { loginStaff } from "./staff-login";

const P1 = "10000000-0000-4000-8000-000000000001";
const INACTIVE = "10000000-0000-4000-8000-000000000002";
const IP = "190.0.0.1";
const PASSWORD = "clave-de-prueba";

const user = (n: number, name: string, app_metadata: object) => ({
  id: `90000000-0000-4000-8000-00000000000${n}`,
  email: `${name}@demo.co`,
  password: PASSWORD,
  app_metadata,
});
const USERS = [
  user(1, "superadmin", { role: "superadmin", project_id: null, name: "Ana" }),
  user(2, "admin", { role: "admin", project_id: P1, name: "Ana" }),
  user(3, "consejo", { role: "consejo", project_id: P1, name: "Ana" }),
  user(4, "contador", { role: "contador", project_id: P1, name: "Ana" }),
  user(5, "residente", { role: "residente", project_id: P1, lot_id: P1, name: "Ana" }),
  user(6, "sinrol", {}),
  user(7, "sinproyecto", { role: "admin", name: "Ana" }),
  user(8, "inactivo", { role: "admin", project_id: INACTIVE, name: "Ana" }),
  user(9, "desactivado", { role: "admin", project_id: P1, name: "Ana", disabled: true }),
];

let pg: PGlite;
let deps: LoginDeps;
let auth: ReturnType<typeof createFakeAuth>;

const login = (name: string, password = PASSWORD, ip = IP) =>
  loginStaff(deps, auth.client, { email: `${name}@demo.co`, password }, ip);

beforeEach(async () => {
  const test = await createTestDb();
  pg = test.pg;
  auth = createFakeAuth(USERS);
  deps = {
    db: test.db,
    secret: "s".repeat(32),
    limits: { windowMinutes: 15, maxPerIp: 6, maxPerTarget: 3 },
    now: () => new Date(),
  };
  await pg.exec(`
    insert into auth.users (id) values ${USERS.map((u) => `('${u.id}')`).join(", ")};
    insert into projects (id, name, nit, status) values
      ('${P1}', 'Proyecto A', '900000001', 'active'), ('${INACTIVE}', 'Proyecto B', '900000002', 'inactive');
  `);
});

describe("loginStaff", () => {
  it.each([
    ["superadmin", null],
    ["admin", P1],
    ["consejo", P1],
    ["contador", P1],
  ])("deja entrar a %s y lo registra en la bitácora", async (role, projectId) => {
    expect(await login(role)).toBe(true);
    const r = await pg.query<object>(
      `select project_id, action, entity_type, after from audit_log`,
    );
    expect(r.rows).toEqual([
      { project_id: projectId, action: "auth.login", entity_type: "staff", after: { role } },
    ]);
    expect((await auth.client.auth.getSession()).data.session).not.toBeNull();
  });

  it.each(["residente", "sinrol", "sinproyecto", "inactivo", "desactivado"])(
    "rechaza a %s con credenciales válidas y cierra la sesión abierta",
    async (name) => {
      expect(await login(name)).toBe(false);
      expect((await auth.client.auth.getSession()).data.session).toBeNull();
      const r = await pg.query(`select 1 from audit_log`);
      expect(r.rows).toHaveLength(0);
    },
  );

  it("bloquea al usuario tras el máximo de fallos, aunque cambie la IP y luego acierte", async () => {
    for (let i = 0; i < 3; i++) expect(await login("admin", "mala", `190.0.0.${i}`)).toBe(false);
    const before = auth.calls.length;
    expect(await login("admin", PASSWORD, "190.0.0.9")).toBe(false);
    // Bloqueado: ni siquiera se consulta a Supabase.
    expect(auth.calls).toHaveLength(before);
    expect(await login("contador", PASSWORD, "190.0.0.9")).toBe(true);
  });

  it("bloquea la IP tras el máximo de fallos, aunque cambie de usuario", async () => {
    for (let i = 0; i < 6; i++) await login(`x${i}`);
    expect(await login("admin")).toBe(false);
    expect(await login("admin", PASSWORD, "190.0.0.9")).toBe(true);
  });
});
