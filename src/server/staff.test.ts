import { asc, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { projects, sessions, staffMembers, staffPasswordTokens, staffProjectAccess, users } from "@/db/schema";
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
import { assignableRoles, inviteStaff, inviteStaffSchema, listStaff, sendStaffPasswordReset, updateStaff, updateStaffSchema } from "./staff";

const panelDb = sharedPanelDb();

const LUIS = "90000000-0000-4000-8000-000000000010";
const OTHER = "90000000-0000-4000-8000-000000000011";
const INVITED = "90000000-0000-4000-8000-000000000012";
const PASSWORD = "clave-segura-123";
const P3 = "10000000-0000-4000-8000-000000000003";
const P_INACTIVE = "10000000-0000-4000-8000-000000000004";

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
    .select({ role: staffMembers.role, status: staffMembers.status })
    .from(staffMembers)
    .where(eq(staffMembers.userId, userId));
  return row;
}

/** Ids de los proyectos a los que entra el usuario. */
async function access(userId: string) {
  const rows = await ctx.db
    .select({ projectId: staffProjectAccess.projectId })
    .from(staffProjectAccess)
    .where(eq(staffProjectAccess.userId, userId))
    .orderBy(asc(staffProjectAccess.projectId));
  return rows.map((r) => r.projectId);
}

beforeEach(async () => {
  ctx = await panelDb.fresh();
  mailer = memoryMailer();
  await ctx.db.insert(projects).values([
    { id: P3, name: "Tres", nit: "900000003" },
    { id: P_INACTIVE, name: "Cuatro", nit: "900000004", status: "inactive" },
  ]);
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
  const uno = { id: P1, name: "Uno", active: true };
  it("lista a todos los usuarios con su estado y sus proyectos (el superadmin entra a todos)", async () => {
    await ctx.db.insert(staffProjectAccess).values({ userId: INVITED, projectId: P_INACTIVE });
    expect(await listStaff(ctx.db, session())).toEqual([
      { id: ACTOR, name: "Ana", email: "ana@demo.test", role: "admin", status: "active", projects: [uno] },
      {
        id: INVITED,
        name: "Inés",
        email: "inv@demo.co",
        role: "contador",
        status: "invited",
        projects: [{ id: P_INACTIVE, name: "Cuatro", active: false }, uno],
      },
      { id: LUIS, name: "Luis", email: "luis@demo.co", role: "consejo", status: "disabled", projects: [uno] },
      {
        id: OTHER,
        name: "Otro",
        email: "otro@demo.co",
        role: "admin",
        status: "active",
        projects: [{ id: P2, name: "Dos", active: true }],
      },
      { id: SUPERADMIN, name: "Sara", email: "sara@demo.test", role: "superadmin", status: "active", projects: [] },
    ]);
  });
});

describe("esquemas", () => {
  it("admin, consejo y contador necesitan al menos un proyecto; el superadmin ninguno (se ignoran)", () => {
    const base = { name: "Nora", email: "nora@demo.co" };
    for (const role of ["admin", "consejo", "contador"] as const) {
      expect(inviteStaffSchema.safeParse({ ...base, role, projectIds: [] }).success).toBe(false);
      expect(updateStaffSchema.safeParse({ role, active: true, projectIds: [] }).success).toBe(false);
    }
    expect(inviteStaffSchema.parse({ ...base, role: "superadmin", projectIds: [P1] }).projectIds).toEqual([]);
    expect(inviteStaffSchema.parse({ ...base, role: "contador", projectIds: [P1, P1, P2] }).projectIds).toEqual([P1, P2]);
    expect(inviteStaffSchema.safeParse({ ...base, role: "contador", projectIds: ["1 or 1=1"] }).success).toBe(false);
    expect(inviteStaffSchema.safeParse({ ...base, role: "contador", projectIds: P1 }).success).toBe(false);
  });
});

describe("inviteStaff", () => {
  const input = { name: "Nora", email: "nora@demo.co", role: "contador" as const, projectIds: [P1] };

  it("crea el usuario invitado con sus proyectos, sin contraseña, le envía el enlace y lo audita", async () => {
    const id = await inviteStaff(deps(), input);
    expect(await status(id)).toEqual({ role: "contador", status: "invited" });
    expect(await access(id)).toEqual([P1]);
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
    expect(log.map((l) => [l.action, l.project_id, l.entity_id, l.actor_user_id])).toEqual([
      ["staff.invited", P1, id, ACTOR],
      ["staff.project_access_added", P1, id, ACTOR],
    ]);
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

  it("invita con varios proyectos: un acceso por proyecto, cada uno auditado en su proyecto", async () => {
    const id = await inviteStaff(deps(), { ...input, projectIds: [P2, P3] });
    expect(await access(id)).toEqual([P2, P3]);
    const added = (await ctx.audit()).filter((l) => l.action === "staff.project_access_added");
    expect(added.map((l) => l.project_id).sort()).toEqual([P2, P3]);
  });

  it.each([
    ["inactivo", P_INACTIVE],
    ["que no existe", "10000000-0000-4000-8000-000000000099"],
  ])("no invita con un proyecto %s y no deja nada", async (_case, projectId) => {
    await expect(inviteStaff(deps(), { ...input, projectIds: [P1, projectId] })).rejects.toThrow(
      /no existe o está inactivo/,
    );
    expect(await ctx.db.select().from(users).where(eq(users.email, input.email))).toEqual([]);
    expect(await ctx.audit()).toEqual([]);
    expect(mailer.sent).toEqual([]);
  });

  it("un superadmin invitado no recibe filas de acceso", async () => {
    const id = await inviteStaff(deps(), { ...input, role: "superadmin" as const, projectIds: [] });
    expect(await status(id)).toEqual({ role: "superadmin", status: "invited" });
    expect(await access(id)).toEqual([]);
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

    await updateStaff(deps(), "90000000-0000-4000-8000-000000000013", { role: "admin", active: false, projectIds: [P1] });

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
    await updateStaff(deps(), LUIS, { role: "consejo", active: true, projectIds: [P1] });
    expect((await status(LUIS))?.status).toBe("active");
    await updateStaff(deps(), INVITED, { role: "contador", active: false, projectIds: [P1] });
    await updateStaff(deps(), INVITED, { role: "contador", active: true, projectIds: [P1] });
    expect((await status(INVITED))?.status).toBe("invited");
  });

  it("cambia el rol: el nuevo rige desde la siguiente petición y se audita", async () => {
    await updateStaff(deps(), INVITED, { role: "consejo", active: true, projectIds: [P1] });
    expect(await status(INVITED)).toEqual({ role: "consejo", status: "invited" });
    expect(await access(INVITED)).toEqual([P1]);
    expect((await ctx.audit()).map((l) => l.action)).toEqual(["staff.role_changed"]);
  });

  it("sin cambios no audita", async () => {
    await updateStaff(deps(), LUIS, { role: "consejo", active: false, projectIds: [P1] });
    expect(await ctx.audit()).toEqual([]);
  });

  it.each([
    ["que no existe", "90000000-0000-4000-8000-000000000099"],
    ["con un id inválido", "no-es-uuid"],
  ])("no cambia a un usuario %s", async (_case, id) => {
    await expect(updateStaff(deps(), id, { role: "admin", active: false, projectIds: [P1] })).rejects.toThrow(/no existe/);
    expect(await ctx.audit()).toEqual([]);
  });

  it("añade y quita proyectos: cada cambio queda en audit_log en su proyecto, en la misma transacción", async () => {
    await updateStaff(deps(), INVITED, { role: "contador", active: true, projectIds: [P2, P3] });
    expect(await access(INVITED)).toEqual([P2, P3]);
    const log = await ctx.audit();
    expect(log.map((l) => [l.action, l.project_id, l.entity_id]).sort()).toEqual(
      [
        ["staff.project_access_added", P2, INVITED],
        ["staff.project_access_added", P3, INVITED],
        ["staff.project_access_removed", P1, INVITED],
      ].sort(),
    );
    expect(log.find((l) => l.action === "staff.project_access_removed")).toMatchObject({ before: { projectId: P1 } });
  });

  it("si la bitácora falla, no cambia ningún acceso", async () => {
    await ctx.sql.exec(
      `create trigger audit_log_fail before insert on audit_log for each row signal sqlstate '45000' set message_text = 'falla'`,
    );
    try {
      await expect(
        updateStaff(deps(), INVITED, { role: "contador", active: true, projectIds: [P2] }),
      ).rejects.toThrow();
    } finally {
      await ctx.sql.exec(`drop trigger audit_log_fail`);
    }
    expect(await access(INVITED)).toEqual([P1]);
  });

  it("conserva un acceso a un proyecto inactivo, pero no deja añadir uno nuevo inactivo", async () => {
    await ctx.db.insert(staffProjectAccess).values({ userId: INVITED, projectId: P_INACTIVE });
    await updateStaff(deps(), INVITED, { role: "contador", active: true, projectIds: [P1, P_INACTIVE, P2] });
    expect(await access(INVITED)).toEqual([P1, P2, P_INACTIVE]);
    await expect(
      updateStaff(deps(), LUIS, { role: "consejo", active: false, projectIds: [P1, P_INACTIVE] }),
    ).rejects.toThrow(/inactivo/);
    expect(await access(LUIS)).toEqual([P1]);
  });

  it("al quitarle el proyecto que tenía elegido, se borra su elección", async () => {
    await ctx.db.insert(staffProjectAccess).values({ userId: INVITED, projectId: P2 });
    await ctx.db.update(staffMembers).set({ activeProjectId: P2 }).where(eq(staffMembers.userId, INVITED));
    await updateStaff(deps(), INVITED, { role: "contador", active: true, projectIds: [P1] });
    const [row] = await ctx.db
      .select({ active: staffMembers.activeProjectId })
      .from(staffMembers)
      .where(eq(staffMembers.userId, INVITED));
    expect(row?.active).toBeNull();
  });

  it("al volverlo superadmin se quitan sus filas de acceso (entra a todos), auditado", async () => {
    await updateStaff(deps(), INVITED, { role: "superadmin", active: true, projectIds: [] });
    expect(await access(INVITED)).toEqual([]);
    expect((await ctx.audit()).map((l) => l.action).sort()).toEqual(["staff.project_access_removed", "staff.role_changed"]);
  });

  it("de superadmin a otro rol exige proyectos y los asigna", async () => {
    await seedStaffUser(ctx.db, { email: "otro-super@demo.co", role: "superadmin", projectId: null, password: PASSWORD });
    await updateStaff(deps(), SUPERADMIN, { role: "contador", active: true, projectIds: [P1, P2] });
    expect(await status(SUPERADMIN)).toEqual({ role: "contador", status: "active" });
    expect(await access(SUPERADMIN)).toEqual([P1, P2]);
  });

  it("un superadmin no se desactiva ni se quita el rol a sí mismo", async () => {
    await expect(updateStaff(deps(), ACTOR, { role: "admin", active: false, projectIds: [P1] })).rejects.toThrow(/tu propio rol/);
  });

  it("no deja sin superadmin activo: ni desactivarlo ni quitarle el rol", async () => {
    await expect(updateStaff(deps(), SUPERADMIN, { role: "superadmin", active: false, projectIds: [] })).rejects.toThrow(
      /al menos un superadmin/,
    );
    await expect(updateStaff(deps(), SUPERADMIN, { role: "admin", active: true, projectIds: [P1] })).rejects.toThrow(
      /al menos un superadmin/,
    );
    expect((await status(SUPERADMIN))?.status).toBe("active");
    expect(await ctx.audit()).toEqual([]);
  });

  it("con otro superadmin activo, sí puede desactivarlo", async () => {
    await seedStaffUser(ctx.db, { email: "otro-super@demo.co", role: "superadmin", projectId: null, password: PASSWORD });
    await updateStaff(deps(), SUPERADMIN, { role: "superadmin", active: false, projectIds: [] });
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

  it("no lo envía a un desactivado ni a un usuario que no existe", async () => {
    await expect(sendStaffPasswordReset(deps(), LUIS)).rejects.toThrow(/Reactiva/);
    await expect(sendStaffPasswordReset(deps(), "90000000-0000-4000-8000-000000000099")).rejects.toThrow(/no existe/);
    expect(mailer.sent).toEqual([]);
  });

  it("si el envío falla, no queda en la bitácora ni el enlace", async () => {
    await expect(sendStaffPasswordReset({ ...deps(), mailer: failingMailer }, ACTOR)).rejects.toThrow();
    expect(await ctx.audit()).toEqual([]);
    expect(await ctx.db.select().from(staffPasswordTokens)).toEqual([]);
  });
});

it.each(["admin", "consejo", "contador", "portero"] as const)("solo el superadmin gestiona usuarios: %s no", async (role) => {
  await expect(listStaff(ctx.db, session(role))).rejects.toThrow(ForbiddenError);
  await expect(inviteStaff(deps(role), { name: "X", email: "x@demo.co", role: "admin", projectIds: [P1] })).rejects.toThrow(
    ForbiddenError,
  );
  await expect(updateStaff(deps(role), LUIS, { role: "admin", active: true, projectIds: [P1] })).rejects.toThrow(ForbiddenError);
  await expect(sendStaffPasswordReset(deps(role), ACTOR)).rejects.toThrow(ForbiddenError);
  expect(mailer.sent).toEqual([]);
  expect(await ctx.audit()).toEqual([]);
});

describe("rol portero", () => {
  const porteroInput = { name: "Vigilante", email: "vigilante@demo.co", role: "portero" as const, projectIds: [P1, P3] };
  /** Las tres condiciones de la vista previa local: Portería (con código) se abre. */
  const localPreview = () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VERCEL", undefined);
    vi.stubEnv("DATABASE_URL", "mysql://kopro:clave@127.0.0.1:3306/kopro_dev");
  };
  afterEach(() => vi.unstubAllEnvs());

  it("con Portería bloqueada, el rol no aparece y el servidor rechaza asignarlo", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(assignableRoles()).toEqual(["superadmin", "admin", "consejo", "contador"]);
    await expect(inviteStaff(deps(), porteroInput)).rejects.toThrow("Elige el rol.");
    await expect(updateStaff(deps(), LUIS, { role: "portero", active: true, projectIds: [P1] })).rejects.toThrow("Elige el rol.");
    expect(await status(LUIS)).toEqual({ role: "consejo", status: "disabled" });
    expect(mailer.sent).toEqual([]);
    expect(await ctx.audit()).toEqual([]);
  });

  it("con Portería abierta, el superadmin lo invita con uno o varios proyectos, como a los demás", async () => {
    localPreview();
    expect(assignableRoles()).toContain("portero");
    const id = await inviteStaff(deps(), porteroInput);
    expect(await status(id)).toEqual({ role: "portero", status: "invited" });
    expect(await access(id)).toEqual([P1, P3]);
    expect(inviteStaffSchema.safeParse({ ...porteroInput, projectIds: [] }).success).toBe(false);
    expect((await listStaff(ctx.db, session())).find((u) => u.id === id)).toMatchObject({ role: "portero" });
  });

  it("un portero que ya existe conserva su rol al editarlo aunque Portería esté bloqueada", async () => {
    localPreview();
    const id = await inviteStaff(deps(), porteroInput);
    vi.stubEnv("NODE_ENV", "production");
    await updateStaff(deps(), id, { role: "portero", active: true, projectIds: [P1] });
    expect(await access(id)).toEqual([P1]);
    // Y puede pasar a otro rol.
    await updateStaff(deps(), id, { role: "consejo", active: true, projectIds: [P1] });
    expect(await status(id)).toMatchObject({ role: "consejo" });
  });
});
