import "server-only";

import { and, asc, eq } from "drizzle-orm";
import type { z } from "zod";

import { SUPERADMIN_ONLY } from "@/config/roles";
import { projects, staffMembers } from "@/db/schema";
import type {
  createProjectSchema,
  updateProjectSchema,
} from "@/lib/validation/project";

import { recordAudit } from "./audit";
import { listActiveProjectAccess } from "./auth/staff-members";
import type { StaffSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { uniqueViolation, UserError } from "./errors";
import { inTransaction } from "./transaction";
import { assertRole, ForbiddenError } from "./session";

/** Lo único del proyecto que se publica en el ingreso. */
export type ProjectOption = { id: string; name: string };

/** Proyectos activos para el selector del ingreso (página pública). */
export async function listActiveProjects(db: Db): Promise<ProjectOption[]> {
  return db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(eq(projects.status, "active"))
    .orderBy(asc(projects.name), asc(projects.id));
}

/** El proyecto, solo si existe y está activo. */
export async function findActiveProject(db: Db, projectId: string): Promise<ProjectOption | null> {
  const [row] = await db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.status, "active")));
  return row ?? null;
}

/** El proyecto en cualquier estado. Solo para el superadmin. */
export async function findProject(db: Db, projectId: string): Promise<ProjectOption | null> {
  const [row] = await db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(eq(projects.id, projectId));
  return row ?? null;
}

export type ProjectRow = { id: string; name: string; nit: string; status: "active" | "inactive" };

/** Todos los proyectos, también los inactivos. Solo el superadmin ve más de uno. */
export async function listAllProjects(db: Db, session: StaffSession): Promise<ProjectRow[]> {
  assertRole(session, SUPERADMIN_ONLY);
  return db
    .select({ id: projects.id, name: projects.name, nit: projects.nit, status: projects.status })
    .from(projects)
    .orderBy(asc(projects.name), asc(projects.id));
}

/** Crea el proyecto, activo. */
export async function createProject(
  db: Db,
  session: StaffSession,
  input: z.infer<typeof createProjectSchema>,
): Promise<string> {
  assertRole(session, SUPERADMIN_ONLY);
  try {
    return await inTransaction(db, async (tx) => {
      // Id generado aquí (MariaDB no tiene `returning` en Drizzle); se relee lo guardado.
      const projectId = crypto.randomUUID();
      await tx.insert(projects).values({ ...input, id: projectId });
      const [created] = await tx.select().from(projects).where(eq(projects.id, projectId));
      if (!created) throw new Error("No se creó el proyecto.");
      await recordAudit(tx, session, {
        projectId,
        action: "project.created",
        entityType: "project",
        entityId: projectId,
        after: { name: created.name, nit: created.nit, status: created.status },
      });
      return projectId;
    });
  } catch (error) {
    if (uniqueViolation(error) === "projects_nit_unique") {
      throw new UserError("Ya existe un proyecto con ese NIT.", "nit");
    }
    throw error;
  }
}

export async function updateProject(
  db: Db,
  session: StaffSession,
  projectId: string,
  input: z.infer<typeof updateProjectSchema>,
): Promise<void> {
  assertRole(session, SUPERADMIN_ONLY);
  await inTransaction(db, async (tx) => {
    const [current] = await tx
      .select({ name: projects.name, status: projects.status })
      .from(projects)
      .where(eq(projects.id, projectId))
      .for("update");
    if (!current) throw new UserError("El proyecto no existe.");
    if (current.name === input.name && current.status === input.status) return;
    await tx.update(projects).set(input).where(eq(projects.id, projectId));
    await recordAudit(tx, session, {
      projectId,
      action: "project.updated",
      entityType: "project",
      entityId: projectId,
      before: current,
      after: input,
    });
  });
}

/**
 * Proyectos del selector «Proyecto activo»: todos para el superadmin (también
 * los inactivos); para los demás, solo los suyos activos.
 */
export async function listSwitchableProjects(
  db: Db,
  session: StaffSession,
): Promise<{ id: string; name: string; active: boolean }[]> {
  if (session.role !== "superadmin") return listActiveProjectAccess(db, session.authUserId);
  const rows = await listAllProjects(db, session);
  return rows.map((p) => ({ id: p.id, name: p.name, active: p.status === "active" }));
}

/**
 * Guarda el proyecto activo (solo lo escribe el servidor). El superadmin puede
 * elegir cualquiera; los demás, solo uno activo al que tengan acceso: un id
 * ajeno, aunque exista, se rechaza.
 */
export async function setActiveProject(
  deps: { db: Db; session: StaffSession },
  projectId: string,
): Promise<void> {
  const { db, session } = deps;
  if (session.role === "superadmin") {
    if (!(await findProject(db, projectId))) throw new UserError("El proyecto no existe.");
  } else {
    const allowed = await listActiveProjectAccess(db, session.authUserId);
    if (!allowed.some((p) => p.id === projectId)) throw new ForbiddenError();
  }
  await db
    .update(staffMembers)
    .set({ activeProjectId: projectId })
    .where(eq(staffMembers.userId, session.authUserId));
}
