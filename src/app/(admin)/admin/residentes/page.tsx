import Link from "next/link";
import { Upload, UserPlus } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { todayInBogota } from "@/lib/dates";
import { residentFiltersSchema } from "@/lib/validation/resident";
import { requireProjectSession } from "@/server/auth/staff-session";
import { currentMonthFee } from "@/server/assignment-fees";
import { listDeactivatedResidents, listFreeLots, listResidents } from "@/server/residents";

import { CurrentFeeProvider } from "./current-fee-choice";
import { DeactivatedResidentsTable } from "./deactivated-residents-table";
import { ResidentForm } from "./resident-form";
import { ResidentsTable } from "./residents-table";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Residentes" };

export default async function ResidentsPage({ searchParams }: PageProps<"/admin/residentes">) {
  const session = await requireProjectSession();
  const filters = residentFiltersSchema.parse(await searchParams);
  const [{ rows, total, page }, deactivated] = await Promise.all([
    listResidents(getDb(), session, filters),
    listDeactivatedResidents(getDb(), session, filters.inactivePage),
  ]);
  const canEdit = hasRole(session.role, WRITE_ROLES);
  const freeLots = canEdit ? await listFreeLots(getDb(), session) : [];
  const today = todayInBogota();
  // Si el mes en curso ya tiene cuota generada, el formulario pide qué hacer con la de los lotes nuevos.
  const reference = canEdit ? await currentMonthFee(getDb(), session.projectId, today) : null;
  const currentFee = reference ? { period: reference.period, amount: reference.amount, today } : null;

  return (
    <CurrentFeeProvider value={currentFee}>
      <PageHeader
        title="Residentes"
        description={`Las personas asociadas a los lotes de ${session.projectName}.`}
        actions={
          canEdit ? (
            <>
              <Button asChild variant="outline">
                <Link href="/admin/residentes/importar">
                  <Upload /> Importar
                </Link>
              </Button>
              <ResidentForm
                projectId={session.projectId}
                today={today}
                freeLots={freeLots}
                trigger={
                  <Button>
                    <UserPlus /> Crear residente
                  </Button>
                }
              />
            </>
          ) : null
        }
      />
      <ResidentsTable
        rows={rows}
        total={total}
        page={page}
        projectId={session.projectId}
        today={today}
        canEdit={canEdit}
        freeLots={freeLots}
      />
      {deactivated.total > 0 ? (
        <section aria-labelledby="desactivados" className="mt-10">
          <h2 id="desactivados" className="mb-1 text-lg font-semibold">
            Residentes desactivados
          </h2>
          <p className="mb-4 text-sm text-muted-foreground">
            No aparecen en el panel ni pueden ingresar al portal. Se reactivan con un lote disponible.
          </p>
          <DeactivatedResidentsTable
            rows={deactivated.rows}
            total={deactivated.total}
            page={deactivated.page}
            projectId={session.projectId}
            canEdit={canEdit}
            freeLots={freeLots}
          />
        </section>
      ) : null}
    </CurrentFeeProvider>
  );
}
