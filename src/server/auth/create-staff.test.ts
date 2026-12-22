import { beforeEach, describe, expect, it } from "vitest";

import { sharedTestDb, type TestDb } from "@/test/mariadb";
import { testAuth } from "@/test/staff-auth";

import { createStaffSchema, createStaffUser } from "./create-staff";
import { signInWithPassword } from "./staff-login";

const P1 = "10000000-0000-4000-8000-000000000001";
const valid = {
  email: "ana@demo.co",
  name: "Ana",
  role: "admin" as const,
  projectId: P1 as string | null,
  password: "clave-de-prueba-1",
};

const shared = sharedTestDb();
let t: TestDb;
beforeEach(async () => {
  t = await shared.fresh();
});

describe("createStaffSchema", () => {
  it("exige proyecto para todos menos superadmin", () => {
    expect(createStaffSchema.safeParse(valid).success).toBe(true);
    expect(createStaffSchema.safeParse({ ...valid, projectId: null }).success).toBe(false);
    expect(createStaffSchema.safeParse({ ...valid, role: "superadmin" }).success).toBe(false);
    expect(createStaffSchema.safeParse({ ...valid, role: "superadmin", projectId: null }).success).toBe(true);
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
  it("crea el usuario activo con su rol, proyecto y contraseña, y lo audita sin el correo", async () => {
    const { sql, db } = t;
    await sql.exec(`insert into projects (id, name, nit) values ('${P1}', 'A', '900000001')`);
    const id = await createStaffUser({ db }, valid);
    const staff = await sql.query(`select role, project_id, status from staff_members where user_id = ?`, [id]);
    expect(staff.rows).toEqual([{ role: "admin", project_id: P1, status: "active" }]);
    expect(await signInWithPassword(testAuth(db), valid, new Headers())).toBe(id);
    const audit = await sql.query<{ action: string; actor_type: string }>(`select * from audit_log`);
    expect(audit.rows.map((r) => [r.action, r.actor_type])).toEqual([["staff.created", "system"]]);
    expect(JSON.stringify(audit.rows)).not.toContain(valid.email);
  });

  it("no crea nada si el proyecto no existe o el correo ya está", async () => {
    const { sql, db } = t;
    await expect(createStaffUser({ db }, valid)).rejects.toThrow(/no existe/);
    const superadmin = { ...valid, role: "superadmin" as const, projectId: null };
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
      await expect(createStaffUser({ db }, { ...valid, role: "superadmin", projectId: null })).rejects.toThrow();
      expect((await sql.query(`select id from users`)).rows).toEqual([]);
      expect((await sql.query(`select id from accounts`)).rows).toEqual([]);
    } finally {
      await sql.exec(`drop trigger audit_log_fail`);
    }
  });
});
