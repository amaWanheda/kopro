import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";

import { WRITE_ROLES } from "@/config/roles";
import { P1, P2, panelSession } from "@/test/panel";

import { refresh } from "next/cache";

import { runProjectAction, runProjectQuery, runStaffAction } from "./admin-action";
import { UserError } from "./errors";
import { assertRole } from "./session";

const state = vi.hoisted(() => ({ session: null as unknown }));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("@/db/client", () => ({ getDb: () => ({}) }));
vi.mock("./auth/staff-session", () => ({
  requireStaffSession: async (allowed: Parameters<typeof assertRole>[1]) => {
    const session = state.session as Parameters<typeof assertRole>[0];
    assertRole(session, allowed);
    return session;
  },
}));

const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
const work = vi.fn(async () => "listo");
beforeEach(() => {
  state.session = panelSession("admin");
});
afterEach(() => vi.clearAllMocks());

it("trabaja con el proyecto de la sesión", async () => {
  expect(await runProjectAction("x", WRITE_ROLES, P1, work)).toEqual({ ok: true, data: "listo" });
  expect(work).toHaveBeenCalledWith(
    expect.objectContaining({ session: expect.objectContaining({ projectId: P1 }) }),
  );
});

it.each([["otro proyecto", P2], ["sin proyecto", undefined]])(
  "un projectId del cliente que no es el de la sesión no ejecuta nada: %s",
  async (_case, projectId) => {
    const result = await runProjectAction("x", WRITE_ROLES, projectId, work);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("cambió") });
    expect(work).not.toHaveBeenCalled();
  },
);

it.each(["consejo", "contador"] as const)("%s no ejecuta una acción de escritura", async (role) => {
  state.session = panelSession(role);
  expect(await runProjectAction("x", WRITE_ROLES, P1, work)).toMatchObject({
    ok: false,
    error: "No tienes permiso para esta acción.",
  });
  expect(work).not.toHaveBeenCalled();
});

it("traduce los errores y no filtra detalles internos ni datos personales", async () => {
  const fail = (error: unknown) =>
    runStaffAction("x", WRITE_ROLES, async () => {
      throw error;
    });
  expect(await fail(new UserError("Mensaje", "nit"))).toEqual({
    ok: false,
    error: "Mensaje",
    fields: { nit: "Mensaje" },
  });
  const zod = z.object({ name: z.string("Falta") }).safeParse({});
  expect(await fail(zod.error)).toEqual({ ok: false, error: "Falta", fields: { name: "Falta" } });
  expect(log).not.toHaveBeenCalled();

  const result = await fail(new Error("insert … 1020304050"));
  expect(JSON.stringify(result)).not.toContain("1020304050");
  expect(JSON.stringify(log.mock.calls)).not.toContain("1020304050");
  expect(log).toHaveBeenCalledOnce();
});

it("una acción que cambia datos refresca la página", async () => {
  await runProjectAction("x", WRITE_ROLES, P1, work);
  expect(refresh).toHaveBeenCalledTimes(1);
});

// Bug: abrir «Eliminar residente» pedía la vista previa con una acción que
// refrescaba la página; la tabla se volvía a montar y el diálogo se cerraba solo.
it("una consulta no refresca la página, pero sí valida sesión, rol y proyecto", async () => {
  expect(await runProjectQuery("x", WRITE_ROLES, P1, work)).toEqual({ ok: true, data: "listo" });
  expect(refresh).not.toHaveBeenCalled();
  state.session = panelSession("consejo");
  expect(await runProjectQuery("x", WRITE_ROLES, P1, work)).toMatchObject({ ok: false });
  expect(await runProjectQuery("x", WRITE_ROLES, P2, work)).toMatchObject({ ok: false });
  expect(work).toHaveBeenCalledTimes(1);
});
