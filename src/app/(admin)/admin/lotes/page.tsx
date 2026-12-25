import Link from "next/link";
import { Download, Plus, Upload } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { EXPORT_ROLES, hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { todayInBogota } from "@/lib/dates";
import { lotFiltersSchema } from "@/lib/validation/lot";
import { currentMonthFee } from "@/server/assignment-fees";
import { requireProjectSession } from "@/server/auth/staff-session";
import { listBlocks, listLots } from "@/server/lots";
import { listResidentOptions } from "@/server/residents";

import { CurrentFeeProvider } from "../residentes/current-fee-choice";
import { LotForm, LotFormProvider } from "./lot-form";
import { LotsTable } from "./lots-table";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Lotes" };

export default async function LotsPage({ searchParams }: PageProps<"/admin/lotes">) {
  const session = await requireProjectSession();
  const filters = lotFiltersSchema.parse(await searchParams);
  const db = getDb();
  const [{ rows, total, page }, blocks] = await Promise.all([
    listLots(db, session, filters),
    listBlocks(db, session),
  ]);
  const canEdit = hasRole(session.role, WRITE_ROLES);
  // Para el residente que exige un lote vendido: los residentes activos y la cuota del mes en curso.
  const today = todayInBogota();
  const residents = canEdit ? await listResidentOptions(db, session) : [];
  const reference = canEdit ? await currentMonthFee(db, session.projectId, today) : null;
  const currentFee = reference ? { period: reference.period, amount: reference.amount, today } : null;

  const exportParams = new URLSearchParams();
  for (const key of ["q", "block", "location", "status", "sort"] as const) {
    if (filters[key]) exportParams.set(key, filters[key]);
  }

  return (
    <CurrentFeeProvider value={currentFee}>
    <LotFormProvider value={{ residents, today }}>
      <PageHeader
        title="Lotes"
        description={`Los lotes de ${session.projectName}.`}
        actions={
          <>
            {hasRole(session.role, EXPORT_ROLES) ? (
              <Button asChild variant="outline">
                {/* Descarga: con <a> para que Next no la precargue. */}
                <a href={`/admin/lotes/exportar?${exportParams}`} download>
                  <Download /> Exportar a Excel
                </a>
              </Button>
            ) : null}
            {canEdit ? (
              <>
                <Button asChild variant="outline">
                  <Link href="/admin/lotes/importar">
                    <Upload /> Importar
                  </Link>
                </Button>
                <LotForm
                  projectId={session.projectId}
                  trigger={
                    <Button>
                      <Plus /> Crear lote
                    </Button>
                  }
                />
              </>
            ) : null}
          </>
        }
      />
      <LotsTable
        rows={rows}
        total={total}
        page={page}
        blocks={blocks}
        projectId={session.projectId}
        canEdit={canEdit}
      />
    </LotFormProvider>
    </CurrentFeeProvider>
  );
}
