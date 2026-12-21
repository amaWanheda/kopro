import Link from "next/link";
import { CircleCheck, KeyRound, Ruler, Upload, Users } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { StatCard } from "@/components/ui/stat-card";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatArea } from "@/lib/area";
import { requireProjectSession } from "@/server/auth/staff-session";
import { getProjectTotals } from "@/server/lots";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Inicio" };

export default async function AdminHomePage() {
  const session = await requireProjectSession();
  const totals = await getProjectTotals(getDb(), session);
  const lots = totals.available + totals.sold;
  const ofTotal = `de ${lots.toLocaleString("es-CO")} en total`;

  return (
    <>
      <PageHeader title={`Hola, ${session.userName}`} description={`Así va ${session.projectName}.`} />
      <section aria-label="Totales del proyecto" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label="Lotes disponibles"
          value={totals.available.toLocaleString("es-CO")}
          hint={ofTotal}
          icon={CircleCheck}
          tone="mint"
        />
        <StatCard
          label="Lotes vendidos"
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
