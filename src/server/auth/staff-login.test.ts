import { beforeEach, describe, expect, it } from "vitest";

import { sessions } from "@/db/schema";
import { sharedTestDb, type TestDb, type TestSql } from "@/test/mariadb";
import { seedStaffUser, testAuth } from "@/test/staff-auth";

import { loginStaff } from "./staff-login";

const shared = sharedTestDb();

const P1 = "10000000-0000-4000-8000-000000000001";
const P_INACTIVE = "10000000-0000-4000-8000-000000000002";
const PASSWORD = "clave-segura-123";
const IP = "190.0.0.1";

let sql: TestSql;
let db: TestDb["db"];

beforeEach(async () => {
  ({ sql, db } = await shared.fresh());
  await sql.exec(`
    insert into projects (id, name, nit, status) values
      ('${P1}', 'Uno', '900000001', 'active'), ('${P_INACTIVE}', 'Dos', '900000002', 'inactive');
  `);
  await seedStaffUser(db, { email: "superadmin@demo.co", role: "superadmin", projectId: null, password: PASSWORD });
  for (const role of ["admin", "consejo", "contador"] as const) {
    await seedStaffUser(db, { email: `${role}@demo.co`, role, projectId: P1, password: PASSWORD });
  }
  await seedStaffUser(db, { email: "inactivo@demo.co", role: "admin", projectId: P_INACTIVE, password: PASSWORD });
  await seedStaffUser(db, {
    email: "desactivado@demo.co",
    role: "admin",
    projectId: P1,
    password: PASSWORD,
    status: "disabled",
  });
  // Invitado que, de algún modo, ya tiene contraseña: igual no entra hasta aceptar la invitación.
  await seedStaffUser(db, { email: "invitado@demo.co", role: "admin", projectId: P1, password: PASSWORD, status: "invited" });
});

const login = (name: string, password = PASSWORD, ip = IP) =>
  loginStaff(
    {
      db,
      secret: "s".repeat(32),
      limits: { windowMinutes: 15, maxPerIp: 6, maxPerTarget: 3 },
      now: () => new Date(),
      auth: testAuth(db),
      headers: new Headers(),
    },
    { email: `${name}@demo.co`, password },
    ip,
  );

describe("loginStaff", () => {
  it.each([
    ["superadmin", null],
    ["admin", P1],
    ["consejo", P1],
    ["contador", P1],
  ])("deja entrar a %s, abre la sesión y lo registra en la bitácora", async (role, projectId) => {
    expect(await login(role)).toEqual({ ok: true });
    const r = await sql.query<object>(`select project_id, action, entity_type, after from audit_log`);
    expect(r.rows).toEqual([{ project_id: projectId, action: "auth.login", entity_type: "staff", after: { role } }]);
    expect(await db.select().from(sessions)).toHaveLength(1);
  });

  it("acepta el correo con mayúsculas y espacios", async () => {
    expect(await login(" ADMIN")).toEqual({ ok: true });
  });

  it.each([
    ["nadie", "credentials"],
    ["inactivo", "inactive"],
    ["desactivado", "inactive"],
    ["invitado", "inactive"],
  ] as const)(
    "rechaza a %s sin abrir sesión y da el motivo interno (%s)",
    async (name, reason) => {
      expect(await login(name)).toEqual({ ok: false, reason });
      expect(await db.select().from(sessions)).toEqual([]);
      expect((await sql.query(`select 1 from audit_log`)).rows).toHaveLength(0);
    },
  );

  it("rechaza una contraseña incorrecta", async () => {
    expect(await login("admin", "otra-clave-1")).toEqual({ ok: false, reason: "credentials" });
    expect(await db.select().from(sessions)).toEqual([]);
  });

  it("bloquea al usuario tras el máximo de fallos, aunque cambie la IP y luego acierte", async () => {
    for (let i = 0; i < 3; i++) expect(await login("admin", "mala", `190.0.0.${i}`)).toMatchObject({ ok: false });
    expect(await login("admin", PASSWORD, "190.0.0.9")).toEqual({ ok: false, reason: "locked" });
    expect(await db.select().from(sessions)).toEqual([]);
    expect(await login("contador", PASSWORD, "190.0.0.9")).toEqual({ ok: true });
  });

  it("bloquea la IP tras el máximo de fallos, aunque cambie de usuario", async () => {
    for (let i = 0; i < 6; i++) await login(`x${i}`);
    expect(await login("admin")).toEqual({ ok: false, reason: "locked" });
    expect(await login("admin", PASSWORD, "190.0.0.9")).toEqual({ ok: true });
  });

  it("un ingreso correcto no cuenta como intento fallido", async () => {
    expect(await login("admin")).toEqual({ ok: true });
    expect((await sql.query(`select 1 from login_attempts`)).rows).toEqual([]);
  });
});
