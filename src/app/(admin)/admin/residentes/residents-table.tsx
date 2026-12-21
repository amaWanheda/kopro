"use client";

import { useMemo } from "react";
import { Pencil } from "lucide-react";

import { serverColumns, ServerTable } from "@/components/admin/server-table";
import { useUrlFilters } from "@/components/admin/use-url-filters";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DATA_CONSENT_CHANNEL_LABELS } from "@/config/consent";
import { RESIDENT_RELATION_LABELS } from "@/config/lots";
import { formatDate } from "@/lib/dates";
import { residentSearchTerm } from "@/lib/validation/resident";
import type { FreeLot, ResidentRow } from "@/server/residents";

import { DeleteResident } from "./delete-resident";
import { ResidentForm } from "./resident-form";

const helper = serverColumns<ResidentRow>();

export function ResidentsTable({
  rows,
  total,
  page,
  projectId,
  today,
  canEdit,
  freeLots,
}: {
  rows: ResidentRow[];
  total: number;
  page: number;
  projectId: string;
  today: string;
  canEdit: boolean;
  freeLots: FreeLot[];
}) {
  const { params, pending, set, setLater } = useUrlFilters();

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
        helper.accessor("lots", { header: "Lotes", cell: (i) => <Lots resident={i.row.original} /> }),
        helper.display({
          id: "contact",
          header: "Contacto",
          cell: (i) => <Contact resident={i.row.original} />,
        }),
        helper.accessor("consentDate", {
          header: "Autorización de datos",
          cell: (i) => <Consent resident={i.row.original} />,
        }),
        ...(canEdit
          ? [
              helper.display({
                id: "actions",
                header: () => <span className="sr-only">Acciones</span>,
                cell: (i) => (
                  <div className="flex items-center justify-end gap-1">
                    <EditResident
                      projectId={projectId}
                      today={today}
                      freeLots={freeLots}
                      resident={i.row.original}
                    />
                    <DeleteResident projectId={projectId} resident={i.row.original} />
                  </div>
                ),
              }),
            ]
          : []),
      ]),
    [canEdit, projectId, today, freeLots],
  );

  return (
    <ServerTable
      columns={columns}
      rows={rows}
      total={total}
      page={page}
      pending={pending}
      onPageChange={(next) => set("page", String(next))}
      emptyMessage="No hay residentes con esa búsqueda."
      toolbar={
        <Input
          type="search"
          aria-label="Buscar residente"
          placeholder="Nombre o últimos 4 dígitos de la cédula"
          className="md:max-w-sm"
          autoComplete="off"
          defaultValue={params.get("q") ?? ""}
          // A la URL solo llegan los últimos 4 dígitos, aunque escriban la cédula completa.
          onChange={(e) => setLater("q", residentSearchTerm(e.target.value))}
        />
      }
      renderCard={(r) => (
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <p className="font-semibold">{r.fullName}</p>
            <p className="text-muted-foreground">
              Cédula <MaskedDocument last4={r.documentLast4} />
            </p>
            <Lots resident={r} />
            <Contact resident={r} />
            <Consent resident={r} />
          </div>
          {canEdit ? (
            <div className="flex shrink-0 items-center gap-1">
              <EditResident projectId={projectId} today={today} freeLots={freeLots} resident={r} />
              <DeleteResident projectId={projectId} resident={r} />
            </div>
          ) : null}
        </div>
      )}
    />
  );
}

export function MaskedDocument({ last4 }: { last4: string }) {
  return (
    <span>
      <span aria-hidden="true">•••• </span>
      <span className="sr-only">terminada en </span>
      {last4}
    </span>
  );
}

function Lots({ resident }: { resident: ResidentRow }) {
  return (
    <ul>
      {resident.lots.map((l) => (
        <li key={l.lotId}>
          Mz {l.blockNumber} · Lt {l.lotNumber}{" "}
          <span className="text-xs text-muted-foreground">{RESIDENT_RELATION_LABELS[l.relation]}</span>
        </li>
      ))}
    </ul>
  );
}

function Contact({ resident }: { resident: ResidentRow }) {
  if (!resident.phone && !resident.email) return <span className="text-muted-foreground">—</span>;
  return (
    <div className="min-w-0 break-words">
      {resident.phone ? <p>{resident.phone}</p> : null}
      {resident.email ? <p className="text-xs text-muted-foreground">{resident.email}</p> : null}
    </div>
  );
}

function Consent({ resident }: { resident: ResidentRow }) {
  if (!resident.consentDate || !resident.consentChannel) return <Badge variant="butter">Pendiente</Badge>;
  return (
    <div>
      <p>{formatDate(new Date(`${resident.consentDate}T12:00:00-05:00`))}</p>
      <p className="text-xs text-muted-foreground">
        {DATA_CONSENT_CHANNEL_LABELS[resident.consentChannel]}
      </p>
    </div>
  );
}

function EditResident(props: {
  projectId: string;
  today: string;
  freeLots: FreeLot[];
  resident: ResidentRow;
}) {
  return (
    <ResidentForm
      {...props}
      trigger={
        <Button variant="ghost" size="icon" aria-label={`Editar a ${props.resident.fullName}`}>
          <Pencil />
        </Button>
      }
    />
  );
}
