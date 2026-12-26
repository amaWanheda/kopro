"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { LOGIN_ROLES } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import { runStaffAction } from "@/server/admin-action";
import { setActiveProject } from "@/server/projects";

/**
 * Cambia el proyecto activo y vuelve al inicio de ese proyecto. El servidor
 * comprueba que el usuario tenga acceso: el id del cliente solo se compara.
 * Todos los roles que ingresan (también el portero, entre sus proyectos).
 */
export async function setActiveProjectAction(projectId: unknown): Promise<ActionResult> {
  return runStaffAction("setActiveProject", LOGIN_ROLES, async ({ db, session }) => {
    const id = z.uuid("Elige un proyecto.").parse(projectId);
    await setActiveProject({ db, session }, id);
    // `redirect` solo trae la página de destino: sin esto, el layout (y el
    // selector de la cabecera) se quedaría con el proyecto anterior.
    revalidatePath("/admin", "layout");
    redirect("/admin");
  });
}

