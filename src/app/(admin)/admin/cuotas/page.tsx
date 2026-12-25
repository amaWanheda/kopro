
import { PageHeader } from "@/components/layout/page-header";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { todayInBogota } from "@/lib/dates";
import { feeFiltersSchema } from "@/lib/validation/fees";
import { requireProjectSession } from "@/server/auth/staff-session";
import { listFeeGenerationOptions, listFeeGroups, listFeePeriods } from "@/server/fees";

import { FeesTable } from "./fees-table";
import { FineForm } from "./fine-form";
import { GenerateFees } from "./generate-fees";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Cuotas" };

export default async function FeesPage({ searchParams }: PageProps<"/admin/cuotas">) {
  const session = await requireProjectSession();
  const filters = feeFiltersSchema.parse(await searchParams);
  const canEdit = hasRole(session.role, WRITE_ROLES);
  // Los meses que ya tienen la ordinaria se leen aquí, del proyecto de la sesión,
  // para que «Generar cuotas» no los ofrezca. La generación los vuelve a validar.
  const [{ rows, total, page }, periods, generationOptions] = await Promise.all([
    listFeeGroups(getDb(), session, filters),
    listFeePeriods(getDb(), session),
    canEdit ? listFeeGenerationOptions(getDb(), session) : null,
  ]);

  return (
    <>
      <PageHeader
        title="Cuotas"
        description={`Cuotas de administración de ${session.projectName}. Se generan por rango de meses para los lotes con residente, todos con el mismo valor; las extraordinarias llevan una nota con su motivo. Las multas, para un solo lote.`}
        actions={
          generationOptions ? (
            <>
              <FineForm projectId={session.projectId} />
              <GenerateFees
                projectId={session.projectId}
                options={generationOptions}
                currentMonth={todayInBogota().slice(0, 7)}
              />
            </>
          ) : null
        }
      />
      <FeesTable
        projectId={session.projectId}
        canEdit={canEdit}
        periods={periods}
        rows={rows}
        total={total}
        page={page}
      />
    </>
  );
}
