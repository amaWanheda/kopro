import "server-only";

import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";

import type { StaffRole } from "@/config/roles";
import { getDb } from "@/db/client";
import type { ActionResult } from "@/lib/action-result";

import { requireStaffSession, type ProjectSession, type StaffSession } from "./auth/staff-session";
import type { Db } from "./auth/types";
import { safeErrorDetail, UserError } from "./errors";
import { SectionUnavailableError } from "./sections";
import { ForbiddenError } from "./session";

const GENERIC_ERROR = "No pudimos completar la acción. Intenta de nuevo.";

type Options = {
  /**
   * Refresca la página al terminar bien (por defecto). Una consulta no debe:
   * el refresco vuelve a montar las tablas y cierra los diálogos abiertos.
   */
  refreshPage?: boolean;
};

/**
 * Envoltura de toda server action del panel: sesión, rol y errores. Los detalles
 * solo van al log y sin datos personales.
 */
export async function runStaffAction<T>(
  name: string,
  allowed: readonly StaffRole[],
  work: (ctx: { db: Db; session: StaffSession }) => Promise<T>,
  { refreshPage = true }: Options = {},
): Promise<ActionResult<T>> {
  try {
    const session = await requireStaffSession(allowed);
    const data = await work({ db: getDb(), session });
    if (refreshPage) refresh();
    return { ok: true, data };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof z.ZodError) {
      const fields: Record<string, string> = {};
      for (const issue of error.issues) fields[String(issue.path[0] ?? "")] ??= issue.message;
      return { ok: false, error: error.issues[0]?.message ?? "Revisa los datos.", fields };
    }
    if (error instanceof UserError) {
      return {
        ok: false,
        error: error.message,
        ...(error.field ? { fields: { [error.field]: error.message } } : {}),
      };
    }
    if (error instanceof ForbiddenError) return { ok: false, error: error.message };
    if (error instanceof SectionUnavailableError) return { ok: false, error: error.message };
    console.error(`[panel] falló ${name}: ${safeErrorDetail(error)}`);
    return { ok: false, error: GENERIC_ERROR };
  }
}

/**
 * Igual, para lo que pertenece a un proyecto. El proyecto SIEMPRE sale de la
 * sesión; `renderedProjectId` es el que mostraba la pantalla y solo se compara,
 * para que un superadmin con dos pestañas no guarde en el proyecto equivocado.
 */
export async function runProjectAction<T>(
  name: string,
  allowed: readonly StaffRole[],
  renderedProjectId: unknown,
  work: (ctx: { db: Db; session: ProjectSession }) => Promise<T>,
  options: Options = {},
): Promise<ActionResult<T>> {
  return runStaffAction(
    name,
    allowed,
    async ({ db, session }) => {
      const { projectId } = session;
      if (projectId === null || projectId !== renderedProjectId) {
        throw new UserError("El proyecto activo cambió. Recarga la página y revisa antes de guardar.");
      }
      return work({ db, session: { ...session, projectId } });
    },
    options,
  );
}

/** Igual que `runProjectAction`, para una lectura: no refresca la página. */
export async function runProjectQuery<T>(
  name: string,
  allowed: readonly StaffRole[],
  renderedProjectId: unknown,
  work: (ctx: { db: Db; session: ProjectSession }) => Promise<T>,
): Promise<ActionResult<T>> {
  return runProjectAction(name, allowed, renderedProjectId, work, { refreshPage: false });
}
