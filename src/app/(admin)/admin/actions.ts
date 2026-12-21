"use server";

import { redirect } from "next/navigation";
import { z } from "zod";

import { SUPERADMIN_ONLY } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import { runStaffAction } from "@/server/admin-action";
import { createSupabaseAdminClient } from "@/server/auth/supabase";
import { setActiveProject } from "@/server/projects";

/** Cambia el proyecto activo del superadmin y vuelve al inicio de ese proyecto. */
export async function setActiveProjectAction(projectId: unknown): Promise<ActionResult> {
  return runStaffAction("setActiveProject", SUPERADMIN_ONLY, async ({ db, session }) => {
    const id = z.uuid("Elige un proyecto.").parse(projectId);
    await setActiveProject({ db, session, admin: createSupabaseAdminClient() }, id);
    redirect("/admin");
  });
}
