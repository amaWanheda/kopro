import Link from "next/link";
import { redirect } from "next/navigation";
import { CircleCheck, KeyRound, MessageSquareWarning, Ruler, Upload, Users, Wrench } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { StatCard } from "@/components/ui/stat-card";
import { hasRole, LOGIN_ROLES, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatArea } from "@/lib/area";
import { todayInBogota } from "@/lib/dates";
import { requireStaffSession } from "@/server/auth/staff-session";
import { getProjectTotals } from "@/server/lots";
import { getMaintenanceSummary } from "@/server/maintenance";
import { getPqrSummary } from "@/server/pqr";
import { listSwitchableProjects } from "@/server/projects";
import { isSectionOpen } from "@/server/sections";

import { ProjectChoices } from "./project-choices";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Inicio" };

export default async function AdminHomePage() {
  const session = await requireStaffSession(LOGIN_ROLES);
  const { projectId } = session;
  // El inicio del portero es Portería: aquí solo elige proyecto, sin ver nada más.
  if (session.role === "portero" && projectId !== null) redirect("/admin/porteria");
  const db = getDb();
  if (projectId === null) {
    if (session.role === "superadmin") redirect("/admin/proyectos");
    // Varios proyectos y ninguno elegido: se elige aquí, sin redirigir (las demás páginas traen aquí).
    return (
      <>
        <PageHeader
          title="Elige un proyecto"
          description="Tienes acceso a varios proyectos. Podrás cambiar de proyecto cuando quieras con el selector de arriba."
        />
        <ProjectChoices projects={await listSwitchableProjects(db, session)} />
      </>
    );
  }
  const projectSession = { ...session, projectId };
  // PQR y Mantenimiento: solo con la sección abierta (bloqueada para el cliente, abierta en la vista previa local).
  const today = todayInBogota();
  const [totals, pqr, maintenance] = await Promise.all([
    getProjectTotals(db, projectSession),
    isSectionOpen("pqr") ? getPqrSummary(db, projectSession, today) : null,
    isSectionOpen("mantenimiento") ? getMaintenanceSummary(db, projectSession, today) : null,
  ]);
  const lots = totals.available + totals.sold;
  const ofTotal = `de ${lots.toLocaleString("es-CO")} en total`;

  return (
    <>
      <PageHeader title={`Hola, ${session.userName}`} description={`Así va ${session.projectName}.`} />
      <section aria-label="Totales del proyecto" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label="Lotes sin propietario"
          value={totals.available.toLocaleString("es-CO")}
          hint={ofTotal}
          icon={CircleCheck}
          tone="mint"
        />
        <StatCard
          label="Lotes con propietario"
          value={totals.sold.toLocaleString("es-CO")}
          hint={ofTotal}
          icon={KeyRound}
          tone="lavender"
        />
        <StatCard
          label="Área total"
          value={formatArea(totals.areaM2)}
          hint="Suma de todos los lotes"
          icon={Ruler}
          tone="sky"
        />
        <StatCard
          label="Residentes"
          value={totals.residents.toLocaleString("es-CO")}
          hint="Registrados en el proyecto"
          icon={Users}
          tone="peach"
        />
      </section>
      {pqr ? (
        <Link
          href="/admin/pqr"
          className="mt-6 flex flex-col gap-1 rounded-2xl border bg-card p-5 underline-offset-4 hover:underline sm:flex-row sm:items-center sm:justify-between"
          data-testid="home-pqr"
        >
          <span className="flex items-center gap-2 font-semibold">
            <MessageSquareWarning className="size-5 text-primary" aria-hidden /> PQR
          </span>
          <span className="text-sm">
            {pqr.awaiting.toLocaleString("es-CO")} sin responder · {pqr.overdue.toLocaleString("es-CO")} vencidas
          </span>
        </Link>
      ) : null}
      {maintenance ? (
        <Link
          href="/admin/mantenimiento"
          className="mt-3 flex flex-col gap-1 rounded-2xl border bg-card p-5 underline-offset-4 hover:underline sm:flex-row sm:items-center sm:justify-between"
          data-testid="home-maintenance"
        >
          <span className="flex items-center gap-2 font-semibold">
            <Wrench className="size-5 text-primary" aria-hidden /> Mantenimiento
          </span>
          <span className="text-sm">
            {maintenance.open.toLocaleString("es-CO")} abiertas · {maintenance.overdue.toLocaleString("es-CO")} atrasadas
          </span>
        </Link>
      ) : null}
      {lots === 0 && hasRole(session.role, WRITE_ROLES) ? (
        <div className="mt-6 flex flex-col items-start gap-3 rounded-2xl border bg-card p-5 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-muted-foreground">Este proyecto aún no tiene lotes.</p>
          <Button asChild>
            <Link href="/admin/lotes/importar">
              <Upload /> Importar lotes
            </Link>
          </Button>
        </div>
      ) : null}
    </>
  );
}
