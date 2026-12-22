import { describe, expect, it } from "vitest";

import { sharedPanelDb, P1, P2, panelSession, SUPERADMIN } from "@/test/panel";
import { sharedTestDb } from "@/test/mariadb";

import {
  createProject,
  findActiveProject,
  listActiveProjects,
  listAllProjects,
  setActiveProject,
  updateProject,
} from "./projects";
import { ForbiddenError } from "./session";

const shared = sharedTestDb();
const panelDb = sharedPanelDb();

const A = "10000000-0000-4000-8000-000000000001";
const B = "10000000-0000-4000-8000-000000000002";
const C = "10000000-0000-4000-8000-000000000003";

it("publica solo los proyectos activos, con id y nombre; nacen activos", async () => {
  const { sql, db } = await shared.fresh();
  await sql.exec(`
    insert into projects (id, name, nit) values ('${A}', 'Los Pinos', '900000001'), ('${B}', 'Alameda', '900000002');
    insert into projects (id, name, nit, status) values ('${C}', 'Cerrado', '900000003', 'inactive');
  `);
  // toEqual exacto: si se filtra otro campo (p. ej. el NIT), la prueba falla.
  expect(await listActiveProjects(db)).toEqual([
    { id: B, name: "Alameda" },
    { id: A, name: "Los Pinos" },
  ]);
  expect(await findActiveProject(db, A)).toEqual({ id: A, name: "Los Pinos" });
  expect(await findActiveProject(db, C)).toBeNull();
  expect(await findActiveProject(db, "10000000-0000-4000-8000-000000000099")).toBeNull();
});

describe("gestión de proyectos", () => {
  const input = { name: "Nuevo", nit: "900000099" };

  it("el superadmin crea, edita y desactiva; todo auditado", async () => {
    const { db, audit } = await panelDb.fresh();
    const session = panelSession("superadmin");
    const id = await createProject(db, session, input);
    await updateProject(db, session, id, { name: "Nuevo 2", status: "inactive" });
    expect(await listActiveProjects(db)).toHaveLength(2);
    expect(await listAllProjects(db, session)).toHaveLength(3);
    const log = await audit();
    expect(log.map((l) => l.action)).toEqual(["project.created", "project.updated"]);
    expect(log[1]).toMatchObject({
      project_id: id,
      before: { name: "Nuevo", status: "active" },
      after: { name: "Nuevo 2", status: "inactive" },
    });
    await expect(createProject(db, session, input)).rejects.toThrow(/ese NIT/);
  });

  it.each(["admin", "consejo", "contador"] as const)("%s no gestiona proyectos", async (role) => {
    const { db, audit } = await panelDb.fresh();
    const session = panelSession(role);
    await expect(listAllProjects(db, session)).rejects.toThrow(ForbiddenError);
    await expect(createProject(db, session, input)).rejects.toThrow(ForbiddenError);
    await expect(
      updateProject(db, session, P1, { name: "X", status: "inactive" }),
    ).rejects.toThrow(ForbiddenError);
    await expect(setActiveProject({ db, session }, P2)).rejects.toThrow(ForbiddenError);
    expect(await audit()).toEqual([]);
  });

  it("el superadmin guarda su proyecto activo en staff_members", async () => {
    const { db, sql } = await panelDb.fresh();
    const session = { ...panelSession("superadmin"), authUserId: SUPERADMIN };
    await setActiveProject({ db, session }, P2);
    const { rows } = await sql.query<{ active_project_id: string }>(
      `select active_project_id from staff_members where user_id = ?`,
      [SUPERADMIN],
    );
    expect(rows).toEqual([{ active_project_id: P2 }]);
    await expect(setActiveProject({ db, session }, "10000000-0000-4000-8000-000000000099")).rejects.toThrow(
      /no existe/,
    );
  });
});
