import type { SupabaseClient } from "@supabase/supabase-js";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { createTestDb } from "@/test/pglite";

import { createStaffSchema, createStaffUser } from "./create-staff";

const P1 = "10000000-0000-4000-8000-000000000001";
const USER = "90000000-0000-4000-8000-000000000001";
const valid = {
  email: "ana@demo.co",
  name: "Ana",
  role: "admin" as const,
  projectId: P1 as string | null,
  password: "clave-de-prueba",
};

function fakeAdmin(): { admin: SupabaseClient; calls: { method: string; body: unknown }[] } {
  const calls: { method: string; body: unknown }[] = [];
  const admin = createClient("http://auth.test", "key", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: {
      fetch: async (_url, init) => {
        calls.push({
          method: String(init?.method),
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        return new Response(JSON.stringify({ id: USER }), {
          headers: { "content-type": "application/json" },
        });
      },
    },
  });
  return { admin, calls };
}

describe("createStaffSchema", () => {
  it("exige proyecto para todos menos superadmin", () => {
    expect(createStaffSchema.safeParse(valid).success).toBe(true);
    expect(createStaffSchema.safeParse({ ...valid, projectId: null }).success).toBe(false);
    expect(createStaffSchema.safeParse({ ...valid, role: "superadmin" }).success).toBe(false);
    expect(
      createStaffSchema.safeParse({ ...valid, role: "superadmin", projectId: null }).success,
    ).toBe(true);
  });

  it("rechaza el rol residente y contraseñas cortas", () => {
    expect(createStaffSchema.safeParse({ ...valid, role: "residente" }).success).toBe(false);
    expect(createStaffSchema.safeParse({ ...valid, password: "corta" }).success).toBe(false);
  });
});

describe("createStaffUser", () => {
  it("crea el usuario con su rol y proyecto, y lo audita sin el correo", async () => {
    const { pg, db } = await createTestDb();
    await pg.exec(`insert into projects (id, name, nit) values ('${P1}', 'A', '900000001')`);
    const { admin, calls } = fakeAdmin();
    expect(await createStaffUser({ db, admin }, valid)).toBe(USER);
    expect(calls[0]?.body).toMatchObject({
      email_confirm: true,
      app_metadata: { role: "admin", project_id: P1, name: "Ana" },
    });
    const audit = await pg.query<{ action: string }>(`select * from audit_log`);
    expect(audit.rows.map((r) => r.action)).toEqual(["staff.created"]);
    expect(JSON.stringify(audit.rows)).not.toContain(valid.email);
  });

  it("no crea nada si el proyecto no existe, y deshace el usuario si falla la bitácora", async () => {
    const { pg, db } = await createTestDb();
    const { admin, calls } = fakeAdmin();
    await expect(createStaffUser({ db, admin }, valid)).rejects.toThrow(/no existe/);
    expect(calls).toHaveLength(0);

    await pg.exec(`drop table audit_log`);
    const superadmin = { ...valid, role: "superadmin" as const, projectId: null };
    await expect(createStaffUser({ db, admin }, superadmin)).rejects.toThrow();
    expect(calls[0]?.method).toBe("POST");
    expect(calls.at(-1)?.method).toBe("DELETE");
  });
});
