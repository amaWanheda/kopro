import { beforeEach, describe, expect, it } from "vitest";

import { sharedTestDb, type TestDb } from "@/test/mariadb";
import { testAuth } from "@/test/staff-auth";

import { createStaffSchema, createStaffUser } from "./create-staff";
import { signInWithPassword } from "./staff-login";

const P1 = "10000000-0000-4000-8000-000000000001";
const P2 = "10000000-0000-4000-8000-000000000002";
const valid = {
  email: "ana@demo.co",
  name: "Ana",
  role: "admin" as const,
  projectIds: [P1] as string[],
  password: "clave-de-prueba-1",
};
const superadmin = { ...valid, role: "superadmin" as const, projectIds: [] };

const shared = sharedTestDb();
let t: TestDb;
beforeEach(async () => {
  t = await shared.fresh();
});

describe("createStaffSchema", () => {
  it("exige al menos un proyecto para todos menos superadmin, que va sin ninguno", () => {
    expect(createStaffSchema.safeParse(valid).success).toBe(true);
    expect(createStaffSchema.safeParse({ ...valid, projectIds: [P1, P2] }).success).toBe(true);
    expect(createStaffSchema.safeParse({ ...valid, projectIds: [] }).success).toBe(false);
    expect(createStaffSchema.safeParse({ ...valid, projectIds: ["no-es-uuid"] }).success).toBe(false);
    expect(createStaffSchema.safeParse({ ...valid, role: "superadmin" }).success).toBe(false);
    expect(createStaffSchema.safeParse(superadmin).success).toBe(true);
  });

  it("quita los proyectos repetidos", () => {
    expect(createStaffSchema.parse({ ...valid, projectIds: [P1, P1, P2] }).projectIds).toEqual([P1, P2]);
  });

  it("rechaza el rol residente y aplica la regla de contraseña de la administración", () => {
    expect(createStaffSchema.safeParse({ ...valid, role: "residente" }).success).toBe(false);
    expect(createStaffSchema.safeParse({ ...valid, password: "corta1" }).success).toBe(false);
    expect(createStaffSchema.safeParse({ ...valid, password: "solo-letras-aqui" }).success).toBe(false);
    expect(createStaffSchema.safeParse({ ...valid, password: "1234567890" }).success).toBe(false);
    const sameAsEmail = { ...valid, email: "ana12345678@demo.co", password: "ana12345678" };
    expect(createStaffSchema.safeParse(sameAsEmail).success).toBe(false);
  });
});

describe("createStaffUser", () => {
  it("crea el usuario activo con su rol, sus proyectos y contraseña, y lo audita sin el correo", async () => {
    const { sql, db } = t;
    await sql.exec(`insert into projects (id, name, nit) values ('${P1}', 'A', '900000001'), ('${P2}', 'B', '900000002')`);
    const id = await createStaffUser({ db }, { ...valid, projectIds: [P1, P2] });
    const staff = await sql.query(`select role, status from staff_members where user_id = ?`, [id]);
    expect(staff.rows).toEqual([{ role: "admin", status: "active" }]);
    const access = await sql.query(
      `select project_id from staff_project_access where user_id = ? order by project_id`,
      [id],
    );
    expect(access.rows).toEqual([{ project_id: P1 }, { project_id: P2 }]);
    expect(await signInWithPassword(testAuth(db), valid, new Headers())).toBe(id);
    const audit = await sql.query<{ action: string; actor_type: string; project_id: string }>(
      `select * from audit_log order by action, project_id`,
    );
    expect(audit.rows.map((r) => [r.action, r.project_id, r.actor_type])).toEqual([
      ["staff.created", P1, "system"],
      ["staff.project_access_added", P1, "system"],
      ["staff.project_access_added", P2, "system"],
    ]);
    expect(JSON.stringify(audit.rows)).not.toContain(valid.email);
  });

  it("un superadmin no recibe filas de acceso", async () => {
    const { sql, db } = t;
    await createStaffUser({ db }, superadmin);
    expect((await sql.query(`select * from staff_project_access`)).rows).toEqual([]);
  });

  it("con Portería bloqueada, desde la terminal tampoco se crea un portero", async () => {
    const { sql, db } = t;
    await sql.exec(`insert into projects (id, name, nit, status) values ('${P1}', 'A', '900000001', 'active')`);
    await expect(createStaffUser({ db }, { ...valid, role: "portero" })).rejects.toThrow("Elige el rol.");
    expect((await sql.query(`select id from users`)).rows).toEqual([]);
  });

  it("no crea nada si un proyecto está inactivo", async () => {
    const { sql, db } = t;
    await sql.exec(
      `insert into projects (id, name, nit, status) values ('${P1}', 'A', '900000001', 'active'), ('${P2}', 'B', '900000002', 'inactive')`,
    );
    await expect(createStaffUser({ db }, { ...valid, projectIds: [P1, P2] })).rejects.toThrow(/inactivo/);
    expect((await sql.query(`select id from users`)).rows).toEqual([]);
  });

  it("no crea nada si el proyecto no existe o el correo ya está", async () => {
    const { sql, db } = t;
    await expect(createStaffUser({ db }, valid)).rejects.toThrow(/no existe/);
    await createStaffUser({ db }, superadmin);
    await expect(createStaffUser({ db }, superadmin)).rejects.toThrow(/Usa otro/);
    expect((await sql.query(`select id from users`)).rows).toHaveLength(1);
  });

  it("si falla la bitácora, no queda el usuario", async () => {
    const { sql, db } = t;
    // La base se comparte en el archivo: un trigger en vez de borrar la tabla.
    await sql.exec(
      `create trigger audit_log_fail before insert on audit_log for each row signal sqlstate '45000' set message_text = 'falla'`,
    );
    try {
      await expect(createStaffUser({ db }, superadmin)).rejects.toThrow();
      expect((await sql.query(`select id from users`)).rows).toEqual([]);
      expect((await sql.query(`select id from accounts`)).rows).toEqual([]);
    } finally {
      await sql.exec(`drop trigger audit_log_fail`);
    }
  });
});
