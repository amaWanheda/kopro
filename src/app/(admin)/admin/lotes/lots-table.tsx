"use client";

import { useMemo } from "react";
import Link from "next/link";
import { Pencil, Wallet } from "lucide-react";

import { optionsOf } from "@/components/admin/form-dialog";
import { serverColumns, ServerTable } from "@/components/admin/server-table";
import { useUrlFilters } from "@/components/admin/use-url-filters";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  LOT_LOCATION_LABELS,
  LOT_LOCATIONS,
  LOT_STATUS_LABELS,
  LOT_STATUSES,
  type LotStatus,
} from "@/config/lots";
import { formatArea } from "@/lib/area";
import type { LotListRow } from "@/server/lots";

import { LotForm } from "./lot-form";

const helper = serverColumns<LotListRow>();

export function LotsTable({
  rows,
  total,
  page,
  blocks,
  projectId,
  canEdit,
}: {
  rows: LotListRow[];
  total: number;
  page: number;
  blocks: string[];
  projectId: string;
  canEdit: boolean;
}) {
  const { params, pending, set, setLater } = useUrlFilters();
  const sort = params.get("sort");
  const sorting =
    sort === "resident" || sort === "-resident"
      ? [{ id: "residentName", desc: sort === "-resident" }]
      : [];

  const columns = useMemo(
    () =>
      helper.columns([
        helper.accessor("blockNumber", { header: "Manzana" }),
        helper.accessor("lotNumber", { header: "Lote" }),
        helper.accessor("areaM2", { header: "Área", cell: (i) => formatArea(i.getValue()) }),
        helper.accessor("location", {
          header: "Ubicación",
          cell: (i) => LOT_LOCATION_LABELS[i.getValue()],
        }),
        helper.accessor("status", {
          header: "Estado",
          cell: (i) => <LotStatusBadge status={i.getValue()} />,
        }),
        helper.accessor("residentName", {
          header: "Residente",
          enableSorting: true,
          cell: (i) => <ResidentName lot={i.row.original} />,
        }),
        helper.display({
          id: "account",
          header: () => <span className="sr-only">Saldos</span>,
          cell: (i) => <AccountLink lot={i.row.original} />,
        }),
        ...(canEdit
          ? [
              helper.display({
                id: "actions",
                header: () => <span className="sr-only">Acciones</span>,
                cell: (i) => <EditLot projectId={projectId} lot={i.row.original} />,
              }),
            ]
          : []),
      ]),
    [canEdit, projectId],
  );

  const filters = [
    {
      name: "block",
      label: "Filtrar por manzana",
      all: "Todas las manzanas",
      options: blocks.map((b) => ({ value: b, label: `Manzana ${b}` })),
    },
    {
      name: "location",
      label: "Filtrar por ubicación",
      all: "Toda ubicación",
      options: optionsOf(LOT_LOCATIONS, LOT_LOCATION_LABELS),
    },
    {
      name: "status",
      label: "Filtrar por estado",
      all: "Todo estado",
      options: optionsOf(LOT_STATUSES, LOT_STATUS_LABELS),
    },
  ];

  return (
    <ServerTable
      columns={columns}
      rows={rows}
      total={total}
      page={page}
      pending={pending}
      onPageChange={(next) => set("page", String(next))}
      emptyMessage="No hay lotes con esos filtros."
      sorting={sorting}
      onSortingChange={(next) => {
        const first = next[0];
        set("sort", first ? `${first.desc ? "-" : ""}resident` : "");
      }}
      toolbar={
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Input
            type="search"
            aria-label="Buscar lote o residente"
            placeholder="Buscar: 4-12 o nombre"
            defaultValue={params.get("q") ?? ""}
            onChange={(e) => setLater("q", e.target.value)}
          />
          {filters.map((f) => (
            <NativeSelect
              key={f.name}
              aria-label={f.label}
              value={params.get(f.name) ?? ""}
              onChange={(e) => set(f.name, e.target.value)}
            >
              <option value="">{f.all}</option>
              {f.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </NativeSelect>
          ))}
        </div>
      }
      renderCard={(lot) => (
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="font-semibold">
              Manzana {lot.blockNumber} · Lote {lot.lotNumber}
            </p>
            <p className="mb-1.5 text-sm text-muted-foreground">
              {formatArea(lot.areaM2)} · {LOT_LOCATION_LABELS[lot.location]}
            </p>
            {lot.status === "sold" ? (
              <p className="mb-1.5 text-sm">
                <ResidentName lot={lot} />
              </p>
            ) : null}
            <LotStatusBadge status={lot.status} />
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <AccountLink lot={lot} />
            {canEdit ? <EditLot projectId={projectId} lot={lot} /> : null}
          </div>
        </div>
      )}
    />
  );
}

/** Vendido: nombre o "Falta residente" (datos viejos: se exige al editarlo). Disponible: vacío. */
function ResidentName({ lot }: { lot: LotListRow }) {
  if (lot.status !== "sold") return null;
  if (lot.residentName) return <span>{lot.residentName}</span>;
  return <Badge variant="butter">Falta residente</Badge>;
}

function AccountLink({ lot }: { lot: LotListRow }) {
  return (
    <Button asChild variant="ghost" size="sm">
      <Link
        href={`/admin/lotes/${lot.id}`}
        aria-label={`Saldos de la manzana ${lot.blockNumber}, lote ${lot.lotNumber}`}
      >
        <Wallet /> <span className="hidden sm:inline">Saldos</span>
      </Link>
    </Button>
  );
}

function LotStatusBadge({ status }: { status: LotStatus }) {
  return (
    <Badge variant={status === "available" ? "mint" : "lavender"}>{LOT_STATUS_LABELS[status]}</Badge>
  );
}

function EditLot({ projectId, lot }: { projectId: string; lot: LotListRow }) {
  return (
    <LotForm
      projectId={projectId}
      lot={lot}
      trigger={
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Editar manzana ${lot.blockNumber}, lote ${lot.lotNumber}`}
        >
          <Pencil />
        </Button>
      }
    />
  );
}
