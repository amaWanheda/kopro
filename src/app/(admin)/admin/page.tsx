import Link from "next/link";
import { redirect } from "next/navigation";
import { CircleCheck, KeyRound, Ruler, Upload, Users } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { StatCard } from "@/components/ui/stat-card";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatArea } from "@/lib/area";
import { requireStaffSession } from "@/server/auth/staff-session";
import { getProjectTotals } from "@/server/lots";
import { listSwitchableProjects } from "@/server/projects";

import { ProjectChoices } from "./project-choices";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Inicio" };

export default async function AdminHomePage() {
  const session = await requireStaffSession();
  const db = getDb();
  const { projectId } = session;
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
  const totals = await getProjectTotals(db, { ...session, projectId });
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
