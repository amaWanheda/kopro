import Link from "next/link";
import { ArrowLeft } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { MaintenancePlanStatusBadge, MaintenancePriorityBadge } from "@/components/maintenance/maintenance-ui";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { frequencyLabel } from "@/config/maintenance";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatDay, todayInBogota } from "@/lib/dates";
import { requireProjectSession } from "@/server/auth/staff-session";
import { listMaintenancePlans } from "@/server/maintenance";
import { isLocalPreview, requireSection } from "@/server/sections";

import { GenerateTodayButton } from "../maintenance-forms";

import { PlanDialog, PlanStatusButtons } from "./plan-forms";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Planes de mantenimiento" };

export default async function MaintenancePlansPage() {
  requireSection("admin", "mantenimiento");
  const session = await requireProjectSession();
  const plans = await listMaintenancePlans(getDb(), session);
  const today = todayInBogota();
  const canWrite = hasRole(session.role, WRITE_ROLES);

  return (
    <>
      <PageHeader
        title="Planes preventivos"
        description="Cada día, a las 5:00, se crean las órdenes que toquen. Si la orden anterior sigue abierta, no se crea otra."
        actions={
          <>
            <Button asChild variant="outline">
              <Link href="/admin/mantenimiento">
                <ArrowLeft /> Órdenes
              </Link>
            </Button>
            {canWrite ? <PlanDialog projectId={session.projectId} today={today} plan={null} /> : null}
          </>
        }
      />
      {/* Solo en la vista previa local: no hace falta esperar a las 5:00. */}
      {canWrite && isLocalPreview() ? (
        <div className="mb-4">
          <GenerateTodayButton projectId={session.projectId} />
        </div>
      ) : null}
      <Card>
        <CardContent>
          {plans.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aún no hay planes.</p>
          ) : (
            <ul className="divide-y" aria-label="Planes">
              {plans.map((p) => (
                <li key={p.id} className="flex flex-col gap-2 py-3" data-testid="maintenance-plan">
                  <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                    <span className="min-w-0">
                      <span className="block font-medium break-words">{p.title}</span>
                      <span className="block text-sm">
                        {frequencyLabel(p.frequencyEvery, p.frequencyUnit)}
                        {p.leadDays > 0 ? ` · la orden se crea ${p.leadDays} días antes` : ""}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {p.location}
                        {p.assignee ? ` · ${p.assignee}` : ""}
                        {p.status !== "archived" ? ` · Próxima fecha: ${formatDay(p.nextOn)}` : ""}
                        {p.status !== "archived" && p.hasOpenOrder ? " (espera a que se cierre la orden abierta)" : ""}
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-wrap gap-1">
                      <MaintenancePlanStatusBadge status={p.status} />
                      <MaintenancePriorityBadge priority={p.priority} />
                    </span>
                  </div>
                  {canWrite && p.status !== "archived" ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <PlanDialog
                        projectId={session.projectId}
                        today={today}
                        plan={{
                          id: p.id,
                          title: p.title,
                          description: p.description,
                          location: p.location,
                          priority: p.priority,
                          assignee: p.assignee,
                          startOn: p.startOn,
                          frequencyEvery: p.frequencyEvery,
                          frequencyUnit: p.frequencyUnit,
                          leadDays: p.leadDays,
                          nextOn: p.nextOn,
                          lastOriginOn: p.lastOriginOn,
                        }}
                      />
                      <PlanStatusButtons projectId={session.projectId} planId={p.id} status={p.status} />
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </>
  );
}
