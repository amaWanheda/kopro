
import { PageHeader } from "@/components/layout/page-header";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { feeFiltersSchema } from "@/lib/validation/fees";
import { requireProjectSession } from "@/server/auth/staff-session";
import { listFeeGroups, listFeePeriods } from "@/server/fees";

import { FeesTable } from "./fees-table";
import { FineForm } from "./fine-form";
import { GenerateFees } from "./generate-fees";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Cuotas" };

export default async function FeesPage({ searchParams }: PageProps<"/admin/cuotas">) {
  const session = await requireProjectSession();
  const filters = feeFiltersSchema.parse(await searchParams);
  const [{ rows, total, page }, periods] = await Promise.all([
    listFeeGroups(getDb(), session, filters),
    listFeePeriods(getDb(), session),
  ]);

  return (
    <>
      <PageHeader
        title="Cuotas"
        description={`Cuotas de administración de ${session.projectName}. Se generan por rango de meses para los lotes con residente, con el valor que aprobó la asamblea; las multas, para un solo lote.`}
        actions={
          hasRole(session.role, WRITE_ROLES) ? (
            <>
              <FineForm projectId={session.projectId} />
              <GenerateFees projectId={session.projectId} />
            </>
          ) : null
        }
      />
      <FeesTable
        projectId={session.projectId}
        canEdit={hasRole(session.role, WRITE_ROLES)}
        periods={periods}
        rows={rows}
        total={total}
        page={page}
      />
    </>
  );
}
