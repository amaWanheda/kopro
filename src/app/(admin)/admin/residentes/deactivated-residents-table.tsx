"use client";

import { useMemo } from "react";
import { UserCheck } from "lucide-react";

import { FormDialog } from "@/components/admin/form-dialog";
import { serverColumns, ServerTable } from "@/components/admin/server-table";
import { useUrlFilters } from "@/components/admin/use-url-filters";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/dates";
import type { DeactivatedResidentRow } from "@/server/residents";

import { reactivateResidentAction } from "./actions";
import { LotFields, toInput } from "./resident-form";
import { MaskedDocument } from "./residents-table";

const helper = serverColumns<DeactivatedResidentRow>();

const deletedOn = (day: string) => formatDate(new Date(`${day}T12:00:00-05:00`));

/** Residentes dados de baja: se reactivan asignándoles al menos un lote disponible. */
export function DeactivatedResidentsTable({
  rows,
  total,
  page,
  projectId,
  canEdit,
}: {
  rows: DeactivatedResidentRow[];
  total: number;
  page: number;
  projectId: string;
  canEdit: boolean;
}) {
  const { pending, set } = useUrlFilters();

  const columns = useMemo(
    () =>
      helper.columns([
        helper.accessor("fullName", {
          header: "Nombre",
          cell: (i) => <span className="font-semibold">{i.getValue()}</span>,
        }),
        helper.accessor("documentLast4", {
          header: "Cédula",
          cell: (i) => <MaskedDocument last4={i.getValue()} />,
        }),
        helper.accessor("deletedOn", { header: "Desactivado el", cell: (i) => deletedOn(i.getValue()) }),
        ...(canEdit
          ? [
              helper.display({
                id: "actions",
                header: () => <span className="sr-only">Acciones</span>,
                cell: (i) => <Reactivate projectId={projectId} resident={i.row.original} />,
              }),
            ]
          : []),
      ]),
    [canEdit, projectId],
  );

  return (
    <ServerTable
      columns={columns}
      rows={rows}
      total={total}
      page={page}
      pending={pending}
      onPageChange={(next) => set("inactivePage", String(next))}
      emptyMessage="No hay residentes desactivados."
      renderCard={(r) => (
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <p className="font-semibold">{r.fullName}</p>
            <p className="text-muted-foreground">
              Cédula <MaskedDocument last4={r.documentLast4} />
            </p>
            <p className="text-muted-foreground">Desactivado el {deletedOn(r.deletedOn)}</p>
          </div>
          {canEdit ? <Reactivate projectId={projectId} resident={r} /> : null}
        </div>
      )}
    />
  );
}

function Reactivate({
  projectId,
  resident,
}: {
  projectId: string;
  resident: DeactivatedResidentRow;
}) {
  return (
    <FormDialog
      title={`Reactivar a ${resident.fullName}`}
      description="Vuelve a aparecer en el panel y puede ingresar al portal con los lotes que le asignes."
      submitLabel="Reactivar"
      action={(data) => reactivateResidentAction(projectId, resident.id, toInput(data))}
      trigger={
        <Button variant="outline" size="sm" aria-label={`Reactivar a ${resident.fullName}`}>
          <UserCheck /> Reactivar
        </Button>
      }
    >
      <LotFields projectId={projectId} initial={[]} />
    </FormDialog>
  );
}
