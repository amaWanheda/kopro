"use server";

import { z } from "zod";

import { SUPERADMIN_ONLY } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import { createProjectSchema, updateProjectSchema } from "@/lib/validation/project";
import { runStaffAction } from "@/server/admin-action";
import { createProject, updateProject } from "@/server/projects";

export async function createProjectAction(input: unknown): Promise<ActionResult> {
  return runStaffAction("createProject", SUPERADMIN_ONLY, async ({ db, session }) => {
    await createProject(db, session, createProjectSchema.parse(input));
    return null;
  });
}

/** Aquí el id sí viene de la pantalla: el superadmin gestiona todos los proyectos. */
export async function updateProjectAction(projectId: unknown, input: unknown): Promise<ActionResult> {
  return runStaffAction("updateProject", SUPERADMIN_ONLY, async ({ db, session }) => {
    const id = z.uuid().parse(projectId);
    await updateProject(db, session, id, updateProjectSchema.parse(input));
    return null;
  });
}
