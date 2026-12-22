import { hashPassword } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import { accounts, sessions, users } from "@/db/schema";
import { sharedTestDb, type TestDb } from "@/test/mariadb";

import { createAuth, sessionTiming } from "./better-auth";

const USER_ID = "70000000-0000-4000-8000-000000000001";
const EMAIL = "ana@kopro.test";
const PASSWORD = "clave-segura-123";

const shared = sharedTestDb();
let testDb: TestDb;

const auth = () =>
  createAuth({
    db: testDb.db,
    secret: "s".repeat(32),
    baseURL: "http://localhost:3000",
    idleMinutes: 30,
    nextCookies: false,
    canOpenSession: async (userId) => !blocked.has(userId),
  });

const blocked = new Set<string>();

/** La cookie de sesión de una respuesta, lista para mandarla en `Cookie`. */
function cookieHeader(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

beforeEach(async () => {
  blocked.clear();
  testDb = await shared.fresh();
  // Así crea la app los usuarios: fila en `users` y credencial con el hash de Better Auth.
  await testDb.db.insert(users).values({ id: USER_ID, name: "Ana", email: EMAIL, emailVerified: true });
  await testDb.db.insert(accounts).values({
    accountId: USER_ID,
    providerId: "credential",
    userId: USER_ID,
    password: await hashPassword(PASSWORD),
  });
});

describe("Better Auth sobre MariaDB (adaptador de Drizzle, provider mysql)", () => {
  it("ingresa, lee la sesión y la cierra", async () => {
    const signIn = await auth().api.signInEmail({
      body: { email: EMAIL, password: PASSWORD },
      headers: new Headers(),
      returnHeaders: true,
    });
    expect(signIn.response.user.id).toBe(USER_ID);
    const cookie = cookieHeader(signIn.headers);
    expect(cookie).toMatch(/^kopro\.session_token=/);

    const [row] = await testDb.db.select().from(sessions).where(eq(sessions.userId, USER_ID));
    expect(row?.ipAddress ?? "").toBe("");
    // La sesión vence al cumplirse el plazo de inactividad.
    const ttl = (row?.expiresAt.getTime() ?? 0) - Date.now();
    expect(ttl).toBeGreaterThan(29 * 60_000);
    expect(ttl).toBeLessThanOrEqual(30 * 60_000);

    const session = await auth().api.getSession({ headers: new Headers({ cookie }) });
    expect(session?.user.email).toBe(EMAIL);

    await auth().api.signOut({ headers: new Headers({ cookie }) });
    expect(await testDb.db.select().from(sessions)).toEqual([]);
    expect(await auth().api.getSession({ headers: new Headers({ cookie }) })).toBeNull();
  });

  it("rechaza una contraseña incorrecta y no abre sesión", async () => {
    await expect(
      auth().api.signInEmail({ body: { email: EMAIL, password: "otra-clave-999" }, headers: new Headers() }),
    ).rejects.toMatchObject({ statusCode: 401 });
    expect(await testDb.db.select().from(sessions)).toEqual([]);
  });

  it("no abre sesión si la app no lo permite (desactivado o sin proyecto activo)", async () => {
    blocked.add(USER_ID);
    await expect(
      auth().api.signInEmail({ body: { email: EMAIL, password: PASSWORD }, headers: new Headers() }),
    ).rejects.toBeTruthy();
    expect(await testDb.db.select().from(sessions)).toEqual([]);
  });

  it("no permite el registro público", async () => {
    await expect(
      auth().api.signUpEmail({
        body: { email: "intruso@kopro.test", password: PASSWORD, name: "X" },
        headers: new Headers(),
      }),
    ).rejects.toBeTruthy();
    expect(await testDb.db.select({ id: users.id }).from(users)).toEqual([{ id: USER_ID }]);
  });

  it("una sesión vencida por inactividad ya no sirve", async () => {
    const signIn = await auth().api.signInEmail({
      body: { email: EMAIL, password: PASSWORD },
      headers: new Headers(),
      returnHeaders: true,
    });
    const cookie = cookieHeader(signIn.headers);
    await testDb.db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.userId, USER_ID));
    expect(await auth().api.getSession({ headers: new Headers({ cookie }) })).toBeNull();
  });

  it("cambia la contraseña y cierra las demás sesiones", async () => {
    const login = async () =>
      cookieHeader(
        (
          await auth().api.signInEmail({
            body: { email: EMAIL, password: PASSWORD },
            headers: new Headers(),
            returnHeaders: true,
          })
        ).headers,
      );
    const other = await login();
    const current = await login();
    await auth().api.changePassword({
      body: { currentPassword: PASSWORD, newPassword: "nueva-clave-456", revokeOtherSessions: true },
      headers: new Headers({ cookie: current }),
    });
    expect(await auth().api.getSession({ headers: new Headers({ cookie: other }) })).toBeNull();
    await expect(
      auth().api.signInEmail({ body: { email: EMAIL, password: PASSWORD }, headers: new Headers() }),
    ).rejects.toMatchObject({ statusCode: 401 });
  });
});

describe("sessionTiming", () => {
  it("renueva cada minuto y vence al cumplirse el plazo", () => {
    expect(sessionTiming(480)).toEqual({ expiresIn: 28_800, updateAge: 60 });
    expect(sessionTiming(1)).toEqual({ expiresIn: 60, updateAge: 30 });
  });
});
