import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import { sessions, staffMembers, staffPasswordTokens } from "@/db/schema";
import { newPasswordSchema, RESET_REQUESTED_MESSAGE } from "@/lib/validation/password";
import { sharedTestDb, type TestDb, type TestSql } from "@/test/mariadb";
import {
  LINK_SETTINGS,
  memoryMailer,
  seedStaffUser,
  sessionCookie,
  testAuth,
  tokenFromMail,
} from "@/test/staff-auth";

import { hashToken, issuePasswordLink } from "./password-links";
import {
  changeOwnPassword,
  getPasswordLinkUser,
  InvalidResetLinkError,
  requestPasswordReset,
  setNewPassword,
  WRONG_CURRENT_PASSWORD,
  type ResetRequestDeps,
} from "./password-reset";
import { changePasswordWithAuth, signInWithPassword } from "./staff-login";

const shared = sharedTestDb();

const P1 = "10000000-0000-4000-8000-000000000001";
const ANA = "90000000-0000-4000-8000-000000000001";
const DISABLED = "90000000-0000-4000-8000-000000000002";
const INVITED = "90000000-0000-4000-8000-000000000004";
/** Con números, para probar que la contraseña no puede ser el correo. */
const ANA_EMAIL = "ana.lopez2024@demo.co";
const INES_EMAIL = "ines.ruiz2024@demo.co";
const OLD_PASSWORD = "clave-vieja-123";
const IP = "190.0.0.1";
const PASSWORD = { password: "clave-nueva-segura-7", confirm: "clave-nueva-segura-7" };

let sql: TestSql;
let db: TestDb["db"];
let mailer: ReturnType<typeof memoryMailer>;
let deferred: (() => Promise<void>)[];
let deps: ResetRequestDeps;
const limits = { windowMinutes: 15, maxPerIp: 6, maxPerTarget: 3 };

beforeEach(async () => {
  ({ sql, db } = await shared.fresh());
  mailer = memoryMailer();
  deferred = [];
  deps = {
    db,
    secret: "s".repeat(32),
    limits,
    now: () => new Date(),
    mailer,
    settings: LINK_SETTINGS,
    defer: (task) => deferred.push(task),
    onDeferredError: (error) => {
      throw error;
    },
  };
  await sql.exec(`insert into projects (id, name, nit) values ('${P1}', 'Uno', '900000001')`);
  await seedStaffUser(db, { id: ANA, email: ANA_EMAIL, role: "admin", projectId: P1, password: OLD_PASSWORD });
  await seedStaffUser(db, {
    id: DISABLED,
    email: "dora@demo.co",
    name: "Dora",
    role: "admin",
    projectId: P1,
    password: OLD_PASSWORD,
    status: "disabled",
  });
  await seedStaffUser(db, { id: INVITED, email: INES_EMAIL, name: "Inés", role: "contador", projectId: P1 });
});

/** Ejecuta lo que la acción deja para después de responder. */
async function flush() {
  for (const task of deferred.splice(0)) await task();
}

const audit = async () =>
  (
    await sql.query<{ action: string; entity_id: string; actor_type: string; actor_user_id: string | null }>(
      `select action, entity_id, actor_type, actor_user_id from audit_log order by created_at, action`,
    )
  ).rows;

const linkFor = (userId: string, purpose: "invitation" | "reset" = "reset") =>
  issuePasswordLink(db, { userId, purpose, now: new Date(), ttlMs: 3_600_000 });

describe("requestPasswordReset", () => {
  it("responde el mismo mensaje exista o no el correo, y solo envía si existe y no está desactivado", async () => {
    const results = [];
    for (const email of [ANA_EMAIL.toUpperCase(), "nadie@demo.co", "dora@demo.co"]) {
      results.push(await requestPasswordReset(deps, email, IP));
    }
    await flush();
    expect(new Set(results)).toEqual(new Set([RESET_REQUESTED_MESSAGE]));
    expect(mailer.sent.map((m) => m.to)).toEqual([ANA_EMAIL]);
    expect(mailer.sent[0]?.subject).toMatch(/Restablece/);
    expect(await audit()).toEqual([
      { action: "staff.password_reset_requested", entity_id: ANA, actor_type: "system", actor_user_id: null },
    ]);
  });

  it("el invitado que no alcanzó a crear su contraseña recibe otra invitación", async () => {
    await requestPasswordReset(deps, INES_EMAIL, IP);
    await flush();
    expect(mailer.sent.map((m) => [m.to, m.subject])).toEqual([[INES_EMAIL, expect.stringMatching(/invitaron/)]]);
  });

  it("limita por correo aunque cambie la IP, con el mismo mensaje", async () => {
    for (let i = 0; i < 3; i++) await requestPasswordReset(deps, ANA_EMAIL, `190.0.0.${i}`);
    expect(await requestPasswordReset(deps, ANA_EMAIL, "190.0.0.9")).toBe(RESET_REQUESTED_MESSAGE);
    await flush();
    expect(mailer.sent).toHaveLength(3);
  });

  it("limita por IP aunque cambie el correo", async () => {
    for (let i = 0; i < 6; i++) await requestPasswordReset(deps, `x${i}@demo.co`, IP);
    expect(await requestPasswordReset(deps, ANA_EMAIL, IP)).toBe(RESET_REQUESTED_MESSAGE);
    await flush();
    expect(mailer.sent).toEqual([]);
    await requestPasswordReset(deps, ANA_EMAIL, "190.0.0.9");
    await flush();
    expect(mailer.sent).toHaveLength(1);
  });

  it("no gasta los intentos del ingreso", async () => {
    await requestPasswordReset(deps, ANA_EMAIL, IP);
    const r = await sql.query<{ scope: string }>(`select scope from login_attempts order by scope`);
    expect(r.rows.map((x) => x.scope)).toEqual(["reset_ip", "reset_user"]);
  });
});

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

describe("enlace de un solo uso", () => {
  const setDeps = () => ({ db, now: () => new Date() });

  it("el enlace del correo identifica al usuario; un token cualquiera o vencido, no", async () => {
    await requestPasswordReset(deps, ANA_EMAIL, IP);
    await flush();
    const token = tokenFromMail(mailer.sent[0]);
    expect(await getPasswordLinkUser(db, token, new Date())).toEqual({ id: ANA, email: ANA_EMAIL, invited: false });
    expect(await getPasswordLinkUser(db, "x".repeat(43), new Date())).toBeNull();
    expect(await getPasswordLinkUser(db, "corto", new Date())).toBeNull();
    // Vence a la hora (STAFF_RESET_TTL_MINUTES).
    expect(await getPasswordLinkUser(db, token, new Date(Date.now() + 61 * 60_000))).toBeNull();
  });

  it("guarda la contraseña, gasta el enlace, cierra todas las sesiones y lo audita sin la contraseña", async () => {
    const auth = testAuth(db);
    const old = await auth.api.signInEmail({
      body: { email: ANA_EMAIL, password: OLD_PASSWORD },
      headers: new Headers(),
      returnHeaders: true,
    });
    const token = await linkFor(ANA);

    const result = await setNewPassword(setDeps(), token, PASSWORD);

    expect(result).toEqual({ userId: ANA, email: ANA_EMAIL, password: PASSWORD.password });
    expect(await auth.api.getSession({ headers: new Headers({ cookie: sessionCookie(old.headers) }) })).toBeNull();
    expect(await db.select().from(sessions)).toEqual([]);
    expect(await signInWithPassword(auth, { email: ANA_EMAIL, password: OLD_PASSWORD }, new Headers())).toBeNull();
    expect(await signInWithPassword(auth, { email: ANA_EMAIL, password: PASSWORD.password }, new Headers())).toBe(ANA);
    // Una sola vez.
    await expect(setNewPassword(setDeps(), token, PASSWORD)).rejects.toThrow(InvalidResetLinkError);
    const log = await audit();
    expect(log).toEqual([{ action: "staff.password_changed", entity_id: ANA, actor_type: "user", actor_user_id: ANA }]);
    expect(JSON.stringify(await sql.query(`select * from audit_log`))).not.toContain(PASSWORD.password);
  });

  it("en la base solo queda el hash del token", async () => {
    const token = await linkFor(ANA);
    const [row] = await db.select().from(staffPasswordTokens);
    expect(row?.tokenHash).toBe(hashToken(token));
  });

  it("rechaza en el servidor la contraseña corta sin gastar el enlace", async () => {
    const token = await linkFor(ANA);
    await expect(setNewPassword(setDeps(), token, { password: "corta1", confirm: "corta1" })).rejects.toThrow(
      /al menos 10/,
    );
    expect(await getPasswordLinkUser(db, token, new Date())).not.toBeNull();
  });

  it.each(WEAK)("rechaza una contraseña %s y no la guarda", async (_case, password, message) => {
    const token = await linkFor(ANA);
    await expect(setNewPassword(setDeps(), token, { password, confirm: password })).rejects.toThrow(message);
    expect(await signInWithPassword(testAuth(db), { email: ANA_EMAIL, password: OLD_PASSWORD }, new Headers())).toBe(ANA);
  });

  it.each([
    ["un token inventado", () => Promise.resolve("y".repeat(43))],
    ["el enlace de un desactivado", () => linkFor(DISABLED)],
    [
      "un enlace vencido",
      () => issuePasswordLink(db, { userId: ANA, purpose: "reset", now: new Date(Date.now() - 7_200_000), ttlMs: 3_600_000 }),
    ],
  ])("rechaza %s", async (_case, makeToken) => {
    await expect(setNewPassword(setDeps(), await makeToken(), PASSWORD)).rejects.toThrow(InvalidResetLinkError);
    expect(await audit()).toEqual([]);
  });

  it("pedir un enlace nuevo anula el anterior", async () => {
    const first = await linkFor(ANA);
    await linkFor(ANA);
    await expect(setNewPassword(setDeps(), first, PASSWORD)).rejects.toThrow(InvalidResetLinkError);
  });

  it("dos envíos simultáneos del mismo enlace: solo uno lo usa", async () => {
    const token = await linkFor(ANA);
    const results = await Promise.allSettled([
      setNewPassword(setDeps(), token, PASSWORD),
      setNewPassword(setDeps(), token, PASSWORD),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await audit()).filter((l) => l.action === "staff.password_changed")).toHaveLength(1);
  });
});

describe("aceptar la invitación", () => {
  it("crea la contraseña, deja al usuario activo y lo audita como invitación aceptada", async () => {
    const token = await linkFor(INVITED, "invitation");
    expect(await getPasswordLinkUser(db, token, new Date())).toMatchObject({ invited: true });
    await setNewPassword({ db, now: () => new Date() }, token, PASSWORD);
    const [row] = await db.select({ status: staffMembers.status }).from(staffMembers).where(eq(staffMembers.userId, INVITED));
    expect(row?.status).toBe("active");
    const verified = await sql.query<{ v: number }>(`select email_verified as v from users where id = ?`, [INVITED]);
    expect(verified.rows).toEqual([{ v: 1 }]);
    expect(await signInWithPassword(testAuth(db), { email: INES_EMAIL, password: PASSWORD.password }, new Headers())).toBe(
      INVITED,
    );
    expect(await audit()).toEqual([
      { action: "staff.invitation_accepted", entity_id: INVITED, actor_type: "user", actor_user_id: INVITED },
    ]);
  });

  it("la contraseña tampoco puede ser su correo", async () => {
    const token = await linkFor(INVITED, "invitation");
    await expect(
      setNewPassword({ db, now: () => new Date() }, token, { password: INES_EMAIL, confirm: INES_EMAIL }),
    ).rejects.toThrow(/no puede ser tu correo/);
  });
});

describe("changeOwnPassword (Mi cuenta)", () => {
  const user = { authUserId: ANA, email: ANA_EMAIL, projectId: P1 };

  async function login(): Promise<Headers> {
    const { headers } = await testAuth(db).api.signInEmail({
      body: { email: ANA_EMAIL, password: OLD_PASSWORD },
      headers: new Headers(),
      returnHeaders: true,
    });
    return new Headers({ cookie: sessionCookie(headers) });
  }

  const changeDeps = (current: Headers) => ({
    db,
    secret: "s".repeat(32),
    limits,
    now: () => new Date(),
    changePassword: (cur: string, next: string) => changePasswordWithAuth(testAuth(db), current, cur, next),
  });

  const input = (current: string) => ({ current, ...PASSWORD });

  it("con la contraseña actual correcta, la cambia, cierra las demás sesiones y lo audita", async () => {
    const other = await login();
    const current = await login();
    await changeOwnPassword(changeDeps(current), user, input(OLD_PASSWORD), IP);
    const auth = testAuth(db);
    expect(await auth.api.getSession({ headers: other })).toBeNull();
    expect(await signInWithPassword(auth, { email: ANA_EMAIL, password: PASSWORD.password }, new Headers())).toBe(ANA);
    expect(await audit()).toEqual([
      { action: "staff.password_changed", entity_id: ANA, actor_type: "user", actor_user_id: ANA },
    ]);
  });

  it("con la contraseña actual incorrecta no cambia nada", async () => {
    const current = await login();
    await expect(changeOwnPassword(changeDeps(current), user, input("no-es-la-actual-1"), IP)).rejects.toThrow(
      WRONG_CURRENT_PASSWORD,
    );
    expect(await signInWithPassword(testAuth(db), { email: ANA_EMAIL, password: OLD_PASSWORD }, new Headers())).toBe(ANA);
    expect(await audit()).toEqual([]);
  });

  it("tras el máximo de intentos con la actual incorrecta, bloquea aunque acierte", async () => {
    const current = await login();
    for (let i = 0; i < 3; i++) {
      await expect(changeOwnPassword(changeDeps(current), user, input("no-es-la-actual-1"), IP)).rejects.toThrow();
    }
    await expect(changeOwnPassword(changeDeps(current), user, input(OLD_PASSWORD), IP)).rejects.toThrow(
      /Demasiados intentos/,
    );
  });

  it.each(WEAK)("rechaza una contraseña nueva %s sin comprobar la actual", async (_case, password, message) => {
    const current = await login();
    await expect(
      changeOwnPassword(changeDeps(current), user, { current: OLD_PASSWORD, password, confirm: password }, IP),
    ).rejects.toThrow(message);
    expect((await sql.query(`select * from login_attempts`)).rows).toEqual([]);
  });

  it("la nueva debe ser distinta de la actual", async () => {
    const current = await login();
    const same = { current: "clave-vieja-1234", password: "clave-vieja-1234", confirm: "clave-vieja-1234" };
    await expect(changeOwnPassword(changeDeps(current), user, same, IP)).rejects.toThrow(/distinta de la actual/);
  });
});
