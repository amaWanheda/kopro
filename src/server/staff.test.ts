import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import { sessions, staffMembers, staffPasswordTokens, users } from "@/db/schema";
import { ACTOR, sharedPanelDb, P1, P2, panelSession, SUPERADMIN } from "@/test/panel";
import {
  failingMailer,
  LINK_SETTINGS,
  memoryMailer,
  seedStaffUser,
  sessionCookie,
  testAuth,
  tokenFromMail,
} from "@/test/staff-auth";

import { findValidPasswordLink } from "./auth/password-links";
import { ForbiddenError } from "./session";
import { inviteStaff, listStaff, sendStaffPasswordReset, updateStaff } from "./staff";

const panelDb = sharedPanelDb();

const LUIS = "90000000-0000-4000-8000-000000000010";
const OTHER = "90000000-0000-4000-8000-000000000011";
const INVITED = "90000000-0000-4000-8000-000000000012";
const PASSWORD = "clave-segura-123";

let ctx: Awaited<ReturnType<typeof panelDb.fresh>>;
let mailer: ReturnType<typeof memoryMailer>;

const session = (role: Parameters<typeof panelSession>[0] = "superadmin", projectId = P1) =>
  panelSession(role, projectId);
const deps = (role?: Parameters<typeof panelSession>[0], projectId?: string) => ({
  db: ctx.db,
  session: session(role, projectId),
  mailer,
  settings: LINK_SETTINGS,
});

async function status(userId: string) {
  const [row] = await ctx.db
    .select({ role: staffMembers.role, status: staffMembers.status, projectId: staffMembers.projectId })
    .from(staffMembers)
    .where(eq(staffMembers.userId, userId));
  return row;
}

beforeEach(async () => {
  ctx = await panelDb.fresh();
  mailer = memoryMailer();
  await seedStaffUser(ctx.db, {
    id: LUIS,
    email: "luis@demo.co",
    name: "Luis",
    role: "consejo",
    projectId: P1,
    status: "disabled",
    password: PASSWORD,
  });
  await seedStaffUser(ctx.db, { id: OTHER, email: "otro@demo.co", name: "Otro", role: "admin", projectId: P2, password: PASSWORD });
  await seedStaffUser(ctx.db, { id: INVITED, email: "inv@demo.co", name: "Inés", role: "contador", projectId: P1 });
});

describe("listStaff", () => {
  it("lista los usuarios del proyecto de la sesión y los superadmin, con su estado", async () => {
    expect(await listStaff(ctx.db, session())).toEqual([
      { id: ACTOR, name: "Ana", email: "ana@demo.test", role: "admin", status: "active", projectId: P1 },
      { id: INVITED, name: "Inés", email: "inv@demo.co", role: "contador", status: "invited", projectId: P1 },
      { id: LUIS, name: "Luis", email: "luis@demo.co", role: "consejo", status: "disabled", projectId: P1 },
      { id: SUPERADMIN, name: "Sara", email: "sara@demo.test", role: "superadmin", status: "active", projectId: null },
    ]);
  });

  it("aislamiento: desde otro proyecto no ve los usuarios del primero", async () => {
    expect((await listStaff(ctx.db, session("superadmin", P2))).map((u) => u.id)).toEqual([OTHER, SUPERADMIN]);
  });
});

describe("inviteStaff", () => {
  const input = { name: "Nora", email: "nora@demo.co", role: "contador" } as const;

  it("crea el usuario invitado en el proyecto de la sesión, sin contraseña, le envía el enlace y lo audita", async () => {
    const id = await inviteStaff(deps(), input);
    expect(await status(id)).toEqual({ role: "contador", status: "invited", projectId: P1 });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({ to: "nora@demo.co", subject: expect.stringMatching(/invitaron/) });
    expect(mailer.sent[0]?.text).toMatch(/vence en 3 días/);
    const link = await findValidPasswordLink(ctx.db, tokenFromMail(mailer.sent[0]), new Date());
    expect(link).toMatchObject({ userId: id, purpose: "invitation" });
    // Sin contraseña no puede ingresar.
    await expect(
      testAuth(ctx.db).api.signInEmail({ body: { email: input.email, password: PASSWORD }, headers: new Headers() }),
    ).rejects.toBeTruthy();
    const log = await ctx.audit();
    expect(log.map((l) => [l.action, l.entity_id, l.actor_user_id])).toEqual([["staff.invited", id, ACTOR]]);
    // Ni el correo ni el token en la bitácora.
    expect(JSON.stringify(log)).not.toMatch(/nora@demo\.co|token/);
  });

  it("solo guarda el hash del token", async () => {
    await inviteStaff(deps(), input);
    const token = tokenFromMail(mailer.sent[0]);
    const rows = await ctx.db.select({ hash: staffPasswordTokens.tokenHash }).from(staffPasswordTokens);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0]?.hash).not.toContain(token);
  });

  it("un superadmin invitado no queda atado a un proyecto", async () => {
    const id = await inviteStaff(deps(), { ...input, role: "superadmin" });
    expect(await status(id)).toEqual({ role: "superadmin", status: "invited", projectId: null });
  });

  it("si el correo ya existe, lo explica, no envía nada y no audita", async () => {
    await expect(inviteStaff(deps(), { ...input, email: "luis@demo.co" })).rejects.toThrow(
      /ya tiene un usuario/,
    );
    expect(mailer.sent).toEqual([]);
    expect(await ctx.audit()).toEqual([]);
  });

  it("si el correo no sale, no queda el usuario ni la bitácora", async () => {
    await expect(inviteStaff({ ...deps(), mailer: failingMailer }, input)).rejects.toThrow(/correo falló/);
    expect(await ctx.db.select().from(users).where(eq(users.email, input.email))).toEqual([]);
    expect(await ctx.audit()).toEqual([]);
  });
});

describe("updateStaff", () => {
  async function openSession(email: string) {
    const { headers } = await testAuth(ctx.db).api.signInEmail({
      body: { email, password: PASSWORD },
      headers: new Headers(),
      returnHeaders: true,
    });
    return sessionCookie(headers);
  }

  it("desactiva: cierra sus sesiones al instante, anula sus enlaces y audita antes/después", async () => {
    const auth = testAuth(ctx.db);
    await seedStaffUser(ctx.db, { id: "90000000-0000-4000-8000-000000000013", email: "eva@demo.co", role: "admin", projectId: P1, password: PASSWORD });
    const cookie = await openSession("eva@demo.co");
    expect(await auth.api.getSession({ headers: new Headers({ cookie }) })).not.toBeNull();
    await sendStaffPasswordReset(deps(), "90000000-0000-4000-8000-000000000013");
    const token = tokenFromMail(mailer.sent[0]);

    await updateStaff(deps(), "90000000-0000-4000-8000-000000000013", { role: "admin", active: false });

    expect(await auth.api.getSession({ headers: new Headers({ cookie }) })).toBeNull();
    expect(await ctx.db.select().from(sessions)).toEqual([]);
    expect(await findValidPasswordLink(ctx.db, token, new Date())).toBeNull();
    // Y no puede abrir sesiones nuevas.
    await expect(openSession("eva@demo.co")).rejects.toBeTruthy();
    const log = await ctx.audit();
    expect(log.at(-1)).toMatchObject({
      action: "staff.deactivated",
      before: { role: "admin", status: "active" },
      after: { role: "admin", status: "disabled" },
    });
  });

  it("reactiva: vuelve a activo si ya tenía contraseña, o a invitado si no", async () => {
    await updateStaff(deps(), LUIS, { role: "consejo", active: true });
    expect((await status(LUIS))?.status).toBe("active");
    await updateStaff(deps(), INVITED, { role: "contador", active: false });
    await updateStaff(deps(), INVITED, { role: "contador", active: true });
    expect((await status(INVITED))?.status).toBe("invited");
  });

  it("cambia el rol: el nuevo rige desde la siguiente petición y se audita", async () => {
    await updateStaff(deps(), INVITED, { role: "consejo", active: true });
    expect(await status(INVITED)).toEqual({ role: "consejo", status: "invited", projectId: P1 });
    expect((await ctx.audit()).map((l) => l.action)).toEqual(["staff.role_changed"]);
  });

  it("sin cambios no audita", async () => {
    await updateStaff(deps(), LUIS, { role: "consejo", active: false });
    expect(await ctx.audit()).toEqual([]);
  });

  it.each([
    ["de otro proyecto", OTHER],
    ["que no existe", "90000000-0000-4000-8000-000000000099"],
    ["con un id inválido", "no-es-uuid"],
  ])("no cambia a un usuario %s", async (_case, id) => {
    await expect(updateStaff(deps(), id, { role: "admin", active: false })).rejects.toThrow(/no existe/);
    expect(await ctx.audit()).toEqual([]);
  });

  it("un superadmin no se desactiva ni se quita el rol a sí mismo", async () => {
    await expect(updateStaff(deps(), ACTOR, { role: "admin", active: false })).rejects.toThrow(/tu propio rol/);
  });

  it("no deja sin superadmin activo: ni desactivarlo ni quitarle el rol", async () => {
    await expect(updateStaff(deps(), SUPERADMIN, { role: "superadmin", active: false })).rejects.toThrow(
      /al menos un superadmin/,
    );
    await expect(updateStaff(deps(), SUPERADMIN, { role: "admin", active: true })).rejects.toThrow(
      /al menos un superadmin/,
    );
    expect((await status(SUPERADMIN))?.status).toBe("active");
    expect(await ctx.audit()).toEqual([]);
  });

  it("con otro superadmin activo, sí puede desactivarlo", async () => {
    await seedStaffUser(ctx.db, { email: "otro-super@demo.co", role: "superadmin", projectId: null, password: PASSWORD });
    await updateStaff(deps(), SUPERADMIN, { role: "superadmin", active: false });
    expect((await status(SUPERADMIN))?.status).toBe("disabled");
  });
});

describe("sendStaffPasswordReset", () => {
  it("envía el enlace de restablecimiento al correo del usuario y lo audita sin datos sensibles", async () => {
    await sendStaffPasswordReset(deps(), ACTOR);
    expect(mailer.sent.map((m) => m.to)).toEqual(["ana@demo.test"]);
    expect(mailer.sent[0]?.subject).toMatch(/Restablece/);
    expect(mailer.sent[0]?.text).toMatch(/vence en 1 hora/);
    const log = await ctx.audit();
    expect(log).toMatchObject([{ action: "staff.password_reset_sent", entity_id: ACTOR, after: { role: "admin", purpose: "reset" } }]);
    expect(JSON.stringify(log)).not.toMatch(/ana@demo/);
  });

  it("a un invitado le reenvía la invitación y anula el enlace anterior", async () => {
    await sendStaffPasswordReset(deps(), INVITED);
    const first = tokenFromMail(mailer.sent[0]);
    await sendStaffPasswordReset(deps(), INVITED);
    expect(mailer.sent[1]?.subject).toMatch(/invitaron/);
    expect(await findValidPasswordLink(ctx.db, first, new Date())).toBeNull();
    expect(await findValidPasswordLink(ctx.db, tokenFromMail(mailer.sent[1]), new Date())).not.toBeNull();
  });

  it("no lo envía a un desactivado ni a otro proyecto", async () => {
    await expect(sendStaffPasswordReset(deps(), LUIS)).rejects.toThrow(/Reactiva/);
    await expect(sendStaffPasswordReset(deps(), OTHER)).rejects.toThrow(/no existe/);
    expect(mailer.sent).toEqual([]);
  });

  it("si el envío falla, no queda en la bitácora ni el enlace", async () => {
    await expect(sendStaffPasswordReset({ ...deps(), mailer: failingMailer }, ACTOR)).rejects.toThrow();
    expect(await ctx.audit()).toEqual([]);
    expect(await ctx.db.select().from(staffPasswordTokens)).toEqual([]);
  });
});

it.each(["admin", "consejo", "contador"] as const)("solo el superadmin gestiona usuarios: %s no", async (role) => {
  await expect(listStaff(ctx.db, session(role))).rejects.toThrow(ForbiddenError);
  await expect(inviteStaff(deps(role), { name: "X", email: "x@demo.co", role: "admin" })).rejects.toThrow(
    ForbiddenError,
  );
  await expect(updateStaff(deps(role), LUIS, { role: "admin", active: true })).rejects.toThrow(ForbiddenError);
  await expect(sendStaffPasswordReset(deps(role), ACTOR)).rejects.toThrow(ForbiddenError);
  expect(mailer.sent).toEqual([]);
  expect(await ctx.audit()).toEqual([]);
});
