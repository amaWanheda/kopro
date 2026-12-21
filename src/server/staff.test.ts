import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";

import { ACTOR, createPanelDb, P1, P2, panelSession } from "@/test/panel";

import { ForbiddenError } from "./session";
import { inviteStaff, listStaff, sendStaffPasswordReset, updateStaff } from "./staff";

const LUIS = "90000000-0000-4000-8000-000000000002";
const OTHER = "90000000-0000-4000-8000-000000000003";
const SUPER = "90000000-0000-4000-8000-000000000004";
const RESIDENT = "90000000-0000-4000-8000-000000000005";
const NEW = "90000000-0000-4000-8000-000000000006";
const INVITED = "90000000-0000-4000-8000-000000000007";
const REDIRECT = "https://app.test/restablecer/confirmar";

let ctx: Awaited<ReturnType<typeof createPanelDb>>;
let calls: { method: string; path: string; body: unknown }[];
/** Respuesta de Auth por método y ruta; por defecto, 200 con el usuario nuevo. */
let failures: Record<string, { status: number; body: object }>;
let sent: string[];

const admin = createClient("http://auth.test", "key", {
  auth: { autoRefreshToken: false, persistSession: false },
  global: {
    fetch: async (url, init) => {
      const method = String(init?.method);
      const path = new URL(String(url)).pathname;
      calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : null });
      const response = failures[`${method} ${path}`] ?? { status: 200, body: { id: NEW } };
      return new Response(JSON.stringify(response.body), {
        status: response.status,
        headers: { "content-type": "application/json" },
      });
    },
  },
});

const session = (role: Parameters<typeof panelSession>[0] = "superadmin", projectId = P1) =>
  panelSession(role, projectId);
const deps = (role?: Parameters<typeof panelSession>[0], projectId?: string) => ({
  db: ctx.db,
  admin,
  session: session(role, projectId),
});
const resetDeps = (role?: Parameters<typeof panelSession>[0]) => ({
  db: ctx.db,
  session: session(role),
  sendResetLink: async (email: string) => {
    sent.push(email);
  },
});

beforeEach(async () => {
  ctx = await createPanelDb();
  calls = [];
  failures = {};
  sent = [];
  await ctx.pg.exec(`
    insert into auth.users (id, email, raw_app_meta_data) values
      ('${LUIS}', 'luis@demo.co', '{"role":"consejo","project_id":"${P1}","name":"Luis","disabled":true}'),
      ('${OTHER}', 'otro@demo.co', '{"role":"admin","project_id":"${P2}","name":"Otro"}'),
      ('${SUPER}', 'super@demo.co', '{"role":"superadmin","active_project_id":"${P1}","name":"Super"}'),
      ('${INVITED}', 'inv@demo.co', '{"role":"contador","project_id":"${P1}","name":"Inés","invitation_pending":true}'),
      ('${RESIDENT}', 'r@demo.co', '{"role":"residente","project_id":"${P1}"}');
  `);
});

describe("listStaff", () => {
  it("lista los usuarios del proyecto de la sesión y los superadmin, con su estado", async () => {
    expect(await listStaff(ctx.db, session())).toEqual([
      { id: ACTOR, name: "Ana", email: "ana@demo.co", role: "admin", status: "active", projectId: P1 },
      { id: INVITED, name: "Inés", email: "inv@demo.co", role: "contador", status: "invited", projectId: P1 },
      { id: LUIS, name: "Luis", email: "luis@demo.co", role: "consejo", status: "disabled", projectId: P1 },
      { id: SUPER, name: "Super", email: "super@demo.co", role: "superadmin", status: "active", projectId: null },
    ]);
  });

  it("aislamiento: desde otro proyecto no ve los usuarios del primero", async () => {
    const ids = (await listStaff(ctx.db, session("superadmin", P2))).map((u) => u.id);
    expect(ids).toEqual([OTHER, SUPER]);
  });
});

describe("inviteStaff", () => {
  const input = { name: "Nora", email: "nora@demo.co", role: "contador" as const };

  it("Supabase invita, el rol queda en el proyecto de la sesión y se audita", async () => {
    await inviteStaff({ ...deps(), redirectTo: REDIRECT }, input);
    expect(calls).toMatchObject([
      { method: "POST", path: "/auth/v1/invite", body: { email: "nora@demo.co" } },
      {
        method: "PUT",
        path: `/auth/v1/admin/users/${NEW}`,
        body: {
          app_metadata: { role: "contador", project_id: P1, name: "Nora", invitation_pending: true },
        },
      },
    ]);
    // Nunca viaja una contraseña.
    expect(JSON.stringify(calls)).not.toMatch(/password/);
    expect(await ctx.audit()).toMatchObject([
      { project_id: P1, action: "staff.invited", entity_id: NEW, actor_user_id: ACTOR, after: { role: "contador" } },
    ]);
  });

  it("un superadmin invitado no queda atado a un proyecto", async () => {
    await inviteStaff({ ...deps(), redirectTo: REDIRECT }, { ...input, role: "superadmin" });
    expect(calls[1]?.body).toMatchObject({ app_metadata: { role: "superadmin", project_id: null } });
  });

  it("si el correo ya existe, lo explica y no audita", async () => {
    failures["POST /auth/v1/invite"] = { status: 422, body: { error_code: "email_exists", msg: "x" } };
    await expect(inviteStaff({ ...deps(), redirectTo: REDIRECT }, input)).rejects.toThrow(/ya tiene un usuario/);
    expect(await ctx.audit()).toEqual([]);
  });

  it("si no puede asignar el rol, borra el usuario invitado", async () => {
    failures[`PUT /auth/v1/admin/users/${NEW}`] = { status: 500, body: { message: "x" } };
    await expect(inviteStaff({ ...deps(), redirectTo: REDIRECT }, input)).rejects.toThrow();
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", path: `/auth/v1/admin/users/${NEW}` });
    expect(await ctx.audit()).toEqual([]);
  });
});

describe("updateStaff", () => {
  it("desactiva: lo bloquea en Auth (cierra sus sesiones) y audita el rol antes/después", async () => {
    await updateStaff(deps(), INVITED, { role: "admin", active: false });
    expect(calls).toMatchObject([
      {
        method: "PUT",
        path: `/auth/v1/admin/users/${INVITED}`,
        body: {
          app_metadata: { role: "admin", disabled: true, project_id: P1 },
          ban_duration: "876000h",
        },
      },
    ]);
    expect(await ctx.audit()).toMatchObject([
      {
        action: "staff.deactivated",
        entity_id: INVITED,
        actor_user_id: ACTOR,
        before: { role: "contador", status: "invited" },
        after: { role: "admin", status: "disabled" },
      },
      { action: "staff.role_changed" },
    ]);
  });

  it("reactiva y quita el bloqueo", async () => {
    await updateStaff(deps(), LUIS, { role: "consejo", active: true });
    expect(calls[0]?.body).toEqual({
      app_metadata: { role: "consejo", disabled: false },
      ban_duration: "none",
    });
    expect(await ctx.audit()).toMatchObject([
      { action: "staff.reactivated", before: { status: "disabled" }, after: { status: "active" } },
    ]);
  });

  it("sin cambios no llama a Auth ni audita", async () => {
    await updateStaff(deps(), LUIS, { role: "consejo", active: false });
    expect(calls).toEqual([]);
    expect(await ctx.audit()).toEqual([]);
  });

  it.each([
    ["de otro proyecto", OTHER],
    ["residente", RESIDENT],
  ])("aislamiento: no toca a un usuario %s", async (_case, id) => {
    await expect(updateStaff(deps(), id, { role: "admin", active: false })).rejects.toThrow(/no existe/);
    expect(calls).toEqual([]);
  });

  it("un superadmin no se desactiva ni se quita el rol a sí mismo", async () => {
    await expect(updateStaff(deps(), ACTOR, { role: "superadmin", active: false })).rejects.toThrow(/propio/);
    await expect(updateStaff(deps(), ACTOR, { role: "admin", active: true })).rejects.toThrow(/propio/);
    expect(calls).toEqual([]);
  });

  it("no deja sin superadmin activo: ni desactivarlo ni quitarle el rol", async () => {
    // Los invitados no cuentan como superadmin activo.
    await ctx.pg.exec(`
      insert into auth.users (id, email, raw_app_meta_data) values
        ('${NEW}', 'nuevo@demo.co', '{"role":"superadmin","name":"Nuevo","invitation_pending":true}');
    `);
    await expect(updateStaff(deps(), SUPER, { role: "superadmin", active: false })).rejects.toThrow(
      /al menos un superadmin/,
    );
    await expect(updateStaff(deps(), SUPER, { role: "admin", active: true })).rejects.toThrow(
      /al menos un superadmin/,
    );
    expect(calls).toEqual([]);
    expect(await ctx.audit()).toEqual([]);
  });

  it("con otro superadmin activo, sí puede desactivarlo", async () => {
    await ctx.pg.exec(`
      insert into auth.users (id, email, raw_app_meta_data) values
        ('${NEW}', 'nuevo@demo.co', '{"role":"superadmin","name":"Nuevo"}');
    `);
    await updateStaff(deps(), SUPER, { role: "admin", active: true });
    expect(calls[0]?.body).toMatchObject({
      app_metadata: { role: "admin", project_id: P1, active_project_id: null },
    });
  });

  it("si Auth falla, no queda registro en la bitácora", async () => {
    failures[`PUT /auth/v1/admin/users/${LUIS}`] = { status: 500, body: { message: "x" } };
    await expect(updateStaff(deps(), LUIS, { role: "admin", active: true })).rejects.toThrow();
    expect(await ctx.audit()).toEqual([]);
  });
});

describe("sendStaffPasswordReset", () => {
  it("envía el enlace al correo del usuario y lo audita sin datos sensibles", async () => {
    await sendStaffPasswordReset(resetDeps(), INVITED);
    expect(sent).toEqual(["inv@demo.co"]);
    const [entry] = await ctx.audit();
    expect(entry).toMatchObject({ action: "staff.password_reset_sent", entity_id: INVITED, actor_user_id: ACTOR });
    expect(JSON.stringify(entry)).not.toMatch(/inv@demo\.co/);
  });

  it("no lo envía a un desactivado ni a otro proyecto", async () => {
    await expect(sendStaffPasswordReset(resetDeps(), LUIS)).rejects.toThrow(/Reactiva/);
    await expect(sendStaffPasswordReset(resetDeps(), OTHER)).rejects.toThrow(/no existe/);
    expect(sent).toEqual([]);
  });

  it("si el envío falla, no queda en la bitácora", async () => {
    const failing = { ...resetDeps(), sendResetLink: () => Promise.reject(new Error("smtp")) };
    await expect(sendStaffPasswordReset(failing, INVITED)).rejects.toThrow();
    expect(await ctx.audit()).toEqual([]);
  });
});

it.each(["admin", "consejo", "contador"] as const)("solo el superadmin gestiona usuarios: %s no", async (role) => {
  const input = { name: "N", email: "n@demo.co", role: "admin" as const };
  await expect(listStaff(ctx.db, session(role))).rejects.toThrow(ForbiddenError);
  await expect(inviteStaff({ ...deps(role), redirectTo: REDIRECT }, input)).rejects.toThrow(ForbiddenError);
  await expect(updateStaff(deps(role), LUIS, { role: "admin", active: true })).rejects.toThrow(ForbiddenError);
  await expect(sendStaffPasswordReset(resetDeps(role), INVITED)).rejects.toThrow(ForbiddenError);
  expect(calls).toEqual([]);
  expect(sent).toEqual([]);
});
