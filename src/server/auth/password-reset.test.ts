import type { PGlite } from "@electric-sql/pglite";
import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it } from "vitest";

import { newPasswordSchema, RESET_REQUESTED_MESSAGE } from "@/lib/validation/password";
import { createTestDb } from "@/test/pglite";

import {
  changeOwnPassword,
  InvalidResetSessionError,
  requestPasswordReset,
  setNewPassword,
  WRONG_CURRENT_PASSWORD,
  type ResetRequestDeps,
} from "./password-reset";

const P1 = "10000000-0000-4000-8000-000000000001";
const ADMIN = "90000000-0000-4000-8000-000000000001";
const DISABLED = "90000000-0000-4000-8000-000000000002";
const RESIDENT = "90000000-0000-4000-8000-000000000003";
const INVITED = "90000000-0000-4000-8000-000000000004";
const IP = "190.0.0.1";
const PASSWORD = { password: "clave-nueva-segura-7", confirm: "clave-nueva-segura-7" };

const META: Record<string, object> = {
  [ADMIN]: { role: "admin", project_id: P1, name: "Ana" },
  [DISABLED]: { role: "admin", project_id: P1, name: "Dora", disabled: true },
  [RESIDENT]: { role: "residente", project_id: P1, lot_id: P1 },
  [INVITED]: { role: "contador", project_id: P1, name: "Inés", invitation_pending: true },
};

let pg: PGlite;
let db: Awaited<ReturnType<typeof createTestDb>>["db"];
let sent: string[];
let deferred: (() => Promise<void>)[];
let deps: ResetRequestDeps;

beforeEach(async () => {
  ({ pg, db } = await createTestDb());
  sent = [];
  deferred = [];
  deps = {
    db,
    secret: "s".repeat(32),
    limits: { windowMinutes: 15, maxPerIp: 6, maxPerTarget: 3 },
    now: () => new Date(),
    sendResetLink: async (email) => {
      sent.push(email);
    },
    defer: (task) => deferred.push(task),
    onDeferredError: (error) => {
      throw error;
    },
  };
  await pg.exec(`
    insert into projects (id, name, nit) values ('${P1}', 'Uno', '900000001');
    insert into auth.users (id, email, raw_app_meta_data) values
      ('${ADMIN}', 'ana@demo.co', '${JSON.stringify(META[ADMIN])}'),
      ('${DISABLED}', 'dora@demo.co', '${JSON.stringify(META[DISABLED])}'),
      ('${RESIDENT}', 'r@demo.co', '${JSON.stringify(META[RESIDENT])}'),
      ('${INVITED}', 'ines@demo.co', '${JSON.stringify(META[INVITED])}');
  `);
});

/** Ejecuta lo que la acción deja para después de responder. */
async function flush() {
  for (const task of deferred.splice(0)) await task();
}

const audit = async () =>
  (await pg.query<{ action: string; entity_id: string; actor_type: string; actor_user_id: string | null }>(
    `select action, entity_id, actor_type, actor_user_id from audit_log order by created_at`,
  )).rows;

describe("requestPasswordReset", () => {
  it("responde el mismo mensaje exista o no el correo, y solo envía si existe", async () => {
    const results = [];
    for (const email of ["ANA@demo.co", "nadie@demo.co", "dora@demo.co", "r@demo.co"]) {
      results.push(await requestPasswordReset(deps, email, IP));
    }
    await flush();
    expect(new Set(results)).toEqual(new Set([RESET_REQUESTED_MESSAGE]));
    // Ni al desactivado ni al residente.
    expect(sent).toEqual(["ana@demo.co"]);
    expect(await audit()).toEqual([
      { action: "staff.password_reset_requested", entity_id: ADMIN, actor_type: "system", actor_user_id: null },
    ]);
  });

  it("el invitado que no alcanzó a crear su contraseña también puede pedir el enlace", async () => {
    await requestPasswordReset(deps, "ines@demo.co", IP);
    await flush();
    expect(sent).toEqual(["ines@demo.co"]);
  });

  it("limita por correo aunque cambie la IP, con el mismo mensaje", async () => {
    for (let i = 0; i < 3; i++) await requestPasswordReset(deps, "ana@demo.co", `190.0.0.${i}`);
    expect(await requestPasswordReset(deps, "ana@demo.co", "190.0.0.9")).toBe(RESET_REQUESTED_MESSAGE);
    await flush();
    expect(sent).toHaveLength(3);
  });

  it("limita por IP aunque cambie el correo", async () => {
    for (let i = 0; i < 6; i++) await requestPasswordReset(deps, `x${i}@demo.co`, IP);
    expect(await requestPasswordReset(deps, "ana@demo.co", IP)).toBe(RESET_REQUESTED_MESSAGE);
    await flush();
    expect(sent).toEqual([]);
    await requestPasswordReset(deps, "ana@demo.co", "190.0.0.9");
    await flush();
    expect(sent).toEqual(["ana@demo.co"]);
  });

  it("no gasta los intentos del ingreso", async () => {
    await requestPasswordReset(deps, "ana@demo.co", IP);
    const r = await pg.query<{ scope: string }>(`select scope from login_attempts order by scope`);
    expect(r.rows.map((x) => x.scope)).toEqual(["reset_ip", "reset_user"]);
  });
});

/** Correo del usuario de la sesión en los flujos con Supabase simulado. */
const ANA_EMAIL = "ana.lopez2024@demo.co";

/** Contraseñas débiles para ANA_EMAIL, con el mensaje esperado. */
const WEAK: [string, string, RegExp][] = [
  ["corta", "corta1", /al menos 10/],
  ["sin número", "solo-letras-aqui", /al menos un número/],
  ["sin letra", "1234567890", /al menos una letra/],
  ["igual al correo", "ANA.lopez2024@demo.co", /no puede ser tu correo/],
];

describe("regla de contraseña", () => {
  it.each(WEAK)("newPasswordSchema rechaza una contraseña %s", (_case, password, message) => {
    const result = newPasswordSchema(ANA_EMAIL).safeParse({ password, confirm: password });
    expect(result.error?.issues[0]?.message).toMatch(message);
  });

  it("tampoco admite la parte del correo antes de la @ (si cumple lo demás)", () => {
    const result = newPasswordSchema("ana12345678@demo.co").safeParse({ password: "ANA12345678", confirm: "ANA12345678" });
    expect(result.error?.issues[0]?.message).toMatch(/no puede ser tu correo/);
  });

  it("acepta una contraseña con letras y números, y exige que la confirmación coincida", () => {
    expect(newPasswordSchema("ana@demo.co").safeParse({ password: "diez-char1", confirm: "diez-char1" }).success).toBe(true);
    expect(newPasswordSchema().safeParse({ password: "clave-larga-1", confirm: "otra-clave-1" }).success).toBe(false);
  });
});

const EMAILS: Record<string, string> = {
  [ADMIN]: ANA_EMAIL,
  [DISABLED]: "dora@demo.co",
  [RESIDENT]: "r@demo.co",
  [INVITED]: "ines.ruiz2024@demo.co",
};
let calls: { method: string; path: string; body: unknown }[] = [];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");

/** Cliente real de Supabase contra un Auth simulado que responde como el usuario dado. */
function fakeClient(userId: string) {
  return createClient("http://auth.test", "key", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: {
      fetch: async (url, init) => {
        const u = new URL(String(url));
        const path = `${u.pathname}${u.search}`;
        calls.push({ method: String(init?.method), path, body: init?.body ? JSON.parse(String(init.body)) : null });
        if (u.pathname.endsWith("/logout")) return new Response(null, { status: 204 });
        return json({ id: userId, email: EMAILS[userId], aud: "authenticated", app_metadata: META[userId] });
      },
    },
  });
}

async function sessionFor(userId: string) {
  const client = fakeClient(userId);
  const token = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: userId, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
  const { error } = await client.auth.setSession({ access_token: token, refresh_token: "r" });
  if (error) throw error;
  calls = [];
  return client;
}

const adminClient = () => fakeClient(ADMIN);

describe("setNewPassword (restablecer)", () => {
  it("rechaza en el servidor la contraseña corta, sin llamar a Supabase", async () => {
    const supabase = await sessionFor(ADMIN);
    await expect(
      setNewPassword({ db, admin: adminClient() }, supabase, { password: "corta", confirm: "corta" }),
    ).rejects.toThrow(/al menos 10/);
    expect(calls).toEqual([]);
  });

  it.each(WEAK)("rechaza una contraseña %s y no la guarda", async (_case, password, message) => {
    const supabase = await sessionFor(ADMIN);
    await expect(setNewPassword({ db, admin: adminClient() }, supabase, { password, confirm: password })).rejects.toThrow(message);
    expect(calls.filter((c) => c.method === "PUT")).toEqual([]);
  });

  it("guarda la contraseña, cierra las demás sesiones y lo audita sin la contraseña", async () => {
    const supabase = await sessionFor(ADMIN);
    expect(await setNewPassword({ db, admin: adminClient() }, supabase, PASSWORD)).toBe(ADMIN);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /auth/v1/user",
      "PUT /auth/v1/user",
      "POST /auth/v1/logout?scope=others",
    ]);
    expect(calls[1]?.body).toMatchObject({ password: PASSWORD.password });
    const rows = await pg.query<object>(`select action, actor_user_id, before, after from audit_log`);
    expect(rows.rows).toEqual([
      { action: "staff.password_changed", actor_user_id: ADMIN, before: null, after: { via: "reset_link" } },
    ]);
  });

  it.each([
    ["desactivado", DISABLED],
    ["residente", RESIDENT],
  ])("un usuario %s no puede fijar contraseña", async (_case, id) => {
    const supabase = await sessionFor(id);
    await expect(setNewPassword({ db, admin: adminClient() }, supabase, PASSWORD)).rejects.toThrow(
      InvalidResetSessionError,
    );
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
    expect(await audit()).toEqual([]);
  });
});

describe("setNewPassword (invitación)", () => {
  it("al aceptar la invitación quita la marca de invitado", async () => {
    const supabase = await sessionFor(INVITED);
    await setNewPassword({ db, admin: fakeClient(INVITED) }, supabase, PASSWORD);
    expect(calls.at(-1)).toMatchObject({
      method: "PUT",
      path: `/auth/v1/admin/users/${INVITED}`,
      body: { app_metadata: { invitation_pending: false } },
    });
    expect((await audit()).map((a) => a.action)).toEqual(["staff.invitation_accepted"]);
  });

  it.each([
    ["sin número", "solo-letras-aqui", /al menos un número/],
    ["igual al correo", "ines.ruiz2024@demo.co", /no puede ser tu correo/],
  ])("rechaza una contraseña %s y sigue invitado", async (_case, password, message) => {
    const supabase = await sessionFor(INVITED);
    await expect(
      setNewPassword({ db, admin: fakeClient(INVITED) }, supabase, { password, confirm: password }),
    ).rejects.toThrow(message);
    expect(calls.filter((c) => c.method === "PUT")).toEqual([]);
    expect(await audit()).toEqual([]);
  });
});

describe("changeOwnPassword (Mi cuenta)", () => {
  const CURRENT = "clave-actual-1";
  let verified: string[];
  const accountDeps = () => ({
    ...deps,
    verifyPassword: async (email: string, password: string) => {
      verified.push(email);
      return password === CURRENT;
    },
  });
  const input = (current: string, password = PASSWORD.password) => ({ current, password, confirm: password });

  beforeEach(() => {
    verified = [];
  });

  it("con la contraseña actual correcta, la cambia, cierra las demás sesiones y lo audita", async () => {
    const supabase = await sessionFor(ADMIN);
    await changeOwnPassword(accountDeps(), supabase, input(CURRENT), IP);
    expect(verified).toEqual([ANA_EMAIL]);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /auth/v1/user",
      "PUT /auth/v1/user",
      "POST /auth/v1/logout?scope=others",
    ]);
    const rows = await pg.query<object>(`select action, actor_user_id, before, after from audit_log`);
    expect(rows.rows).toEqual([
      { action: "staff.password_changed", actor_user_id: ADMIN, before: null, after: { via: "account" } },
    ]);
    expect(JSON.stringify(rows.rows)).not.toMatch(/clave/);
    // Un cambio correcto no deja intentos fallidos.
    expect((await pg.query(`select 1 from login_attempts`)).rows).toEqual([]);
  });

  it("con la contraseña actual incorrecta no cambia nada", async () => {
    const supabase = await sessionFor(ADMIN);
    await expect(changeOwnPassword(accountDeps(), supabase, input("equivocada-1"), IP)).rejects.toThrow(
      WRONG_CURRENT_PASSWORD,
    );
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
    expect(await audit()).toEqual([]);
  });

  it("tras el máximo de intentos con la actual incorrecta, bloquea aunque acierte", async () => {
    const supabase = await sessionFor(ADMIN);
    for (let i = 0; i < 3; i++) {
      await expect(changeOwnPassword(accountDeps(), supabase, input(`mala-clave-${i}`), IP)).rejects.toThrow();
    }
    await expect(changeOwnPassword(accountDeps(), supabase, input(CURRENT), IP)).rejects.toThrow(/Demasiados intentos/);
    expect(verified).toHaveLength(3);
  });

  it.each(WEAK)("rechaza una contraseña nueva %s sin comprobar la actual", async (_case, password, message) => {
    const supabase = await sessionFor(ADMIN);
    await expect(changeOwnPassword(accountDeps(), supabase, input(CURRENT, password), IP)).rejects.toThrow(message);
    expect(verified).toEqual([]);
    expect(calls.filter((c) => c.method === "PUT")).toEqual([]);
  });

  it("la nueva debe ser distinta de la actual", async () => {
    const supabase = await sessionFor(ADMIN);
    await expect(changeOwnPassword(accountDeps(), supabase, input(CURRENT, CURRENT), IP)).rejects.toThrow(/distinta de la actual/);
  });
});
