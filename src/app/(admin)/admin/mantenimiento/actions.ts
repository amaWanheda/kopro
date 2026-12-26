"use server";

import { MAINTENANCE_MAX_PHOTOS } from "@/config/maintenance";
import { PHOTO_MAX_BYTES } from "@/config/photos";
import { WRITE_ROLES } from "@/config/roles";
import type { ActionResult } from "@/lib/action-result";
import {
  maintenanceCancelSchema,
  maintenanceFinishSchema,
  maintenanceIdSchema,
  maintenanceNoteSchema,
  maintenanceOrderSchema,
  maintenancePlanSchema,
} from "@/lib/validation/maintenance";
import { runProjectAction } from "@/server/admin-action";
import { UserError } from "@/server/errors";
import { generateMaintenanceOrders } from "@/server/jobs/maintenance";
import {
  addMaintenanceNote,
  archiveMaintenancePlan,
  cancelMaintenanceOrder,
  createMaintenanceOrder,
  createMaintenancePlan,
  finishMaintenanceOrder,
  pauseMaintenancePlan,
  resumeMaintenancePlan,
  startMaintenanceOrder,
  updateMaintenanceOrder,
  updateMaintenancePlan,
} from "@/server/maintenance";
import { assertSectionAvailable, isLocalPreview } from "@/server/sections";

/**
 * Acciones de la administración sobre Mantenimiento. Proyecto y usuario salen
 * de la sesión; solo superadmin y admin. Los textos nunca van a los logs.
 */

const INVALID_PHOTO = "Cada foto debe ser una imagen JPEG válida.";

/** Fotos del formulario (`photos`), ya reducidas por el navegador; el servidor las vuelve a comprobar. */
async function photosFrom(data: FormData): Promise<Buffer[]> {
  const all = data.getAll("photos");
  if (all.some((f) => !(f instanceof File))) throw new UserError(INVALID_PHOTO, "photos");
  const files = all.filter((f): f is File => f instanceof File && f.size > 0);
  if (files.length > MAINTENANCE_MAX_PHOTOS) throw new UserError(`Puedes adjuntar máximo ${MAINTENANCE_MAX_PHOTOS} fotos.`, "photos");
  if (files.some((f) => f.size > PHOTO_MAX_BYTES)) throw new UserError("Cada foto puede pesar máximo 300 KB.", "photos");
  return Promise.all(files.map(async (f) => Buffer.from(await f.arrayBuffer())));
}

const orderInput = (data: FormData) =>
  maintenanceOrderSchema.parse({
    title: data.get("title"),
    description: data.get("description"),
    location: data.get("location"),
    priority: data.get("priority"),
    assignee: data.get("assignee"),
    dueOn: data.get("dueOn"),
  });

const planInput = (data: FormData) =>
  maintenancePlanSchema.parse({
    title: data.get("title"),
    description: data.get("description"),
    location: data.get("location"),
    priority: data.get("priority"),
    assignee: data.get("assignee"),
    startOn: data.get("startOn"),
    every: data.get("every"),
    unit: data.get("unit"),
    leadDays: data.get("leadDays"),
  });

/**
 * Orden correctiva con hasta 3 fotos de «Antes». Con `pqrId`, vinculada a esa
 * PQR del proyecto: solo si las dos secciones están abiertas.
 */
export async function createMaintenanceOrderAction(
  renderedProjectId: unknown,
  pqrId: unknown,
  data: FormData,
): Promise<ActionResult<{ id: string }>> {
  return runProjectAction(
    "createMaintenanceOrder",
    WRITE_ROLES,
    renderedProjectId,
    async ({ db, session }) => {
      assertSectionAvailable("admin", "mantenimiento");
      let linked: string | null = null;
      if (pqrId !== null && pqrId !== undefined && pqrId !== "") {
        assertSectionAvailable("admin", "pqr");
        const parsed = maintenanceIdSchema.safeParse(pqrId);
        if (!parsed.success) throw new UserError("La PQR no existe.");
        linked = parsed.data;
      }
      const input = orderInput(data);
      const photos = await photosFrom(data);
      const created = await createMaintenanceOrder(db, session, input, photos, { pqrId: linked });
      return { id: created.id };
    },
    { refreshPage: false },
  );
}

export async function updateMaintenanceOrderAction(renderedProjectId: unknown, orderId: unknown, data: FormData): Promise<ActionResult> {
  return runProjectAction("updateMaintenanceOrder", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "mantenimiento");
    await updateMaintenanceOrder(db, session, maintenanceIdSchema.parse(orderId), orderInput(data));
    return null;
  });
}

export async function startMaintenanceOrderAction(renderedProjectId: unknown, orderId: unknown): Promise<ActionResult> {
  return runProjectAction("startMaintenanceOrder", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "mantenimiento");
    await startMaintenanceOrder(db, session, maintenanceIdSchema.parse(orderId));
    return null;
  });
}

/** Terminar: qué se hizo, cuándo (no futura) y hasta 3 fotos de «Después». */
export async function finishMaintenanceOrderAction(renderedProjectId: unknown, orderId: unknown, data: FormData): Promise<ActionResult> {
  return runProjectAction("finishMaintenanceOrder", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "mantenimiento");
    const id = maintenanceIdSchema.parse(orderId);
    const input = maintenanceFinishSchema.parse({ workDone: data.get("workDone"), doneOn: data.get("doneOn") });
    await finishMaintenanceOrder(db, session, id, input, await photosFrom(data));
    return null;
  });
}

export async function cancelMaintenanceOrderAction(renderedProjectId: unknown, orderId: unknown, data: FormData): Promise<ActionResult> {
  return runProjectAction("cancelMaintenanceOrder", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "mantenimiento");
    const { reason } = maintenanceCancelSchema.parse({ reason: data.get("reason") });
    await cancelMaintenanceOrder(db, session, maintenanceIdSchema.parse(orderId), reason);
    return null;
  });
}

export async function addMaintenanceNoteAction(renderedProjectId: unknown, orderId: unknown, data: FormData): Promise<ActionResult> {
  return runProjectAction("addMaintenanceNote", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "mantenimiento");
    const { body } = maintenanceNoteSchema.parse({ body: data.get("body") });
    await addMaintenanceNote(db, session, maintenanceIdSchema.parse(orderId), body);
    return null;
  });
}

export async function createMaintenancePlanAction(renderedProjectId: unknown, data: FormData): Promise<ActionResult> {
  return runProjectAction("createMaintenancePlan", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "mantenimiento");
    await createMaintenancePlan(db, session, planInput(data));
    return null;
  });
}

export async function updateMaintenancePlanAction(renderedProjectId: unknown, planId: unknown, data: FormData): Promise<ActionResult> {
  return runProjectAction("updateMaintenancePlan", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "mantenimiento");
    await updateMaintenancePlan(db, session, maintenanceIdSchema.parse(planId), planInput(data));
    return null;
  });
}

/** Pausar, reanudar o archivar un plan. */
export async function changeMaintenancePlanAction(renderedProjectId: unknown, planId: unknown, event: unknown): Promise<ActionResult> {
  return runProjectAction("changeMaintenancePlan", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "mantenimiento");
    const id = maintenanceIdSchema.parse(planId);
    if (event === "pause") await pauseMaintenancePlan(db, session, id);
    else if (event === "resume") await resumeMaintenancePlan(db, session, id);
    else if (event === "archive") await archiveMaintenancePlan(db, session, id);
    else throw new Error("Cambio de plan inválido.");
    return null;
  });
}

/**
 * Solo en la vista previa local: crea ya las órdenes de hoy de los planes del
 * proyecto de la sesión, con la misma lógica que la tarea de las 5:00.
 */
export async function generateTodayMaintenanceAction(renderedProjectId: unknown): Promise<ActionResult<{ created: number; failed: number }>> {
  return runProjectAction("generateTodayMaintenance", WRITE_ROLES, renderedProjectId, async ({ db, session }) => {
    assertSectionAvailable("admin", "mantenimiento");
    if (!isLocalPreview()) throw new UserError("Esta opción solo existe en la vista previa local.");
    const { created, failed } = await generateMaintenanceOrders(db, new Date(), { projectId: session.projectId });
    return { created, failed };
  });
}
