import "server-only";

import { and, eq, inArray, max } from "drizzle-orm";

import { MAINTENANCE_OPEN_STATUSES } from "@/config/maintenance";
import { maintenanceOrders, maintenancePlans, projects } from "@/db/schema";
import { toBogotaDay } from "@/lib/dates";
import { planDue } from "@/lib/maintenance-schedule";

import { recordSystemAudit } from "../audit";
import type { Db } from "../auth/types";
import { safeErrorDetail } from "../errors";
import { inTransaction } from "../transaction";

import type { JobStep } from "./invoicing";

/**
 * Tarea diaria de Mantenimiento (5:00 de Bogotá): crea las órdenes preventivas
 * que toquen. La lógica no depende de Inngest (`functions.ts` la registra) y la
 * reutiliza el botón «Crear órdenes de hoy» de la vista previa local.
 *
 * - Cada plan va en su propia transacción, con el plan bloqueado: un fallo en
 *   uno no detiene los demás, y dos ejecuciones a la vez se turnan en el bloqueo
 *   (la segunda ve la fecha ya atendida y no repite). El único por proyecto,
 *   plan y fecha de origen es la última defensa.
 * - Si la orden anterior del plan sigue abierta, no se crea otra.
 * - Si la tarea estuvo parada, como máximo una orden por plan: la de la fecha
 *   más reciente que tocaba (`planDue`).
 * - En el log, solo identificadores.
 */

export type PlanRef = { projectId: string; planId: string };

export type PlanOutcome = "created" | "nothing_due" | "open_order" | "inactive";

/**
 * Atiende un plan: crea su orden si toca. Bloqueo plan → proyecto, ambos antes de
 * leer nada más (el número se asigna con el proyecto bloqueado, como en las PQR).
 */
export async function runMaintenancePlan(db: Db, ref: PlanRef, today: string, now: Date): Promise<PlanOutcome> {
  return inTransaction(db, async (tx) => {
    const planWhere = and(eq(maintenancePlans.projectId, ref.projectId), eq(maintenancePlans.id, ref.planId));
    const [plan] = await tx.select().from(maintenancePlans).where(planWhere).for("update");
    // El proyecto se bloquea justo después del plan, antes de cualquier lectura sin
    // bloqueo: en REPEATABLE READ la primera lectura sin bloqueo fija la instantánea, y si
    // se hiciera antes de esperar el proyecto, `max(number)` no vería una orden creada
    // mientras tanto y el número se repetiría.
    await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, ref.projectId)).for("update");
    if (!plan || plan.status !== "active") return "inactive";
    const due = planDue({ startOn: plan.startOn, every: plan.frequencyEvery, unit: plan.frequencyUnit }, plan.leadDays, plan.nextOn, today);
    if (!due) return "nothing_due";

    const [open] = await tx
      .select({ id: maintenanceOrders.id })
      .from(maintenanceOrders)
      .where(
        and(
          eq(maintenanceOrders.projectId, ref.projectId),
          eq(maintenanceOrders.planId, plan.id),
          inArray(maintenanceOrders.status, [...MAINTENANCE_OPEN_STATUSES]),
        ),
      )
      .limit(1);
    // La fecha queda pendiente: al cerrarse la orden, el plan sigue con la próxima futura.
    if (open) return "open_order";

    const [last] = await tx
      .select({ number: max(maintenanceOrders.number) })
      .from(maintenanceOrders)
      .where(eq(maintenanceOrders.projectId, ref.projectId));
    const order = { id: crypto.randomUUID(), number: (last?.number ?? 0) + 1 };
    await tx.insert(maintenanceOrders).values({
      ...order,
      projectId: ref.projectId,
      origin: "preventive",
      planId: plan.id,
      originOn: due.dueOn,
      dueOn: due.dueOn,
      title: plan.title,
      description: plan.description,
      location: plan.location,
      priority: plan.priority,
      assignee: plan.assignee,
      createdAt: now,
      updatedAt: now,
    });
    await tx.update(maintenancePlans).set({ nextOn: due.nextOn }).where(planWhere);
    await recordSystemAudit(tx, {
      projectId: ref.projectId,
      action: "maintenance_order.created",
      entityType: "maintenance_order",
      entityId: order.id,
      after: { number: order.number, origin: "preventive", status: "pending", priority: plan.priority, planId: plan.id, dueOn: due.dueOn, planNextOn: due.nextOn },
    });
    return "created";
  });
}

export type GenerationResult = { plans: number; created: number; failed: number };

/**
 * Atiende los planes activos (de todos los proyectos o de uno), cada uno por su
 * lado. `runPlan` se puede sustituir en las pruebas.
 */
export async function generateMaintenanceOrders(
  db: Db,
  now: Date,
  options: { projectId?: string; runPlan?: typeof runMaintenancePlan } = {},
): Promise<GenerationResult> {
  const runPlan = options.runPlan ?? runMaintenancePlan;
  const today = toBogotaDay(now);
  const plans = await db
    .select({ projectId: maintenancePlans.projectId, planId: maintenancePlans.id })
    .from(maintenancePlans)
    .where(
      and(
        eq(maintenancePlans.status, "active"),
        options.projectId ? eq(maintenancePlans.projectId, options.projectId) : undefined,
      ),
    );
  const result: GenerationResult = { plans: plans.length, created: 0, failed: 0 };
  for (const plan of plans) {
    try {
      if ((await runPlan(db, plan, today, now)) === "created") result.created += 1;
    } catch (error) {
      result.failed += 1;
      console.warn(`[tareas] mantenimiento: falló el plan ${plan.planId} del proyecto ${plan.projectId}: ${safeErrorDetail(error)}`);
    }
  }
  return result;
}

export type MaintenanceJobDeps = {
  /** La sección «Mantenimiento» está abierta (`isSectionOpen`). */
  isOpen(): boolean;
  generate(now: Date): Promise<GenerationResult>;
};

export type MaintenanceSweepResult = { status: "section_closed" } | ({ status: "done" } & GenerationResult);

/** Función diaria: con la sección bloqueada termina sin leer ni escribir datos. */
export async function sweepMaintenancePlans(step: JobStep, deps: MaintenanceJobDeps): Promise<MaintenanceSweepResult> {
  if (!deps.isOpen()) return { status: "section_closed" };
  const result = await step.run("generate-maintenance-orders", () => deps.generate(new Date()));
  return { status: "done", ...result };
}
