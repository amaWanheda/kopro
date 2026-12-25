"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight } from "lucide-react";

import { optionsOf } from "@/components/admin/form-dialog";
import { serverColumns, ServerTable } from "@/components/admin/server-table";
import { useUrlFilters } from "@/components/admin/use-url-filters";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { FEE_KIND_LABELS, FEE_KINDS, type FeeKind } from "@/config/fees";
import { formatPeriodDay } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import type { FeeGroupItem, FeeGroupRow } from "@/server/fees";

import { listFeeGroupItemsAction } from "./actions";
import { EditExtraordinaryFee, EditFeeMonth } from "./edit-fee-month";
import { PeriodFilter } from "./period-filter";

const helper = serverColumns<FeeGroupRow>();

function FeeKindBadge({ kind }: { kind: FeeKind }) {
  const variant = { ordinary: "sky", extraordinary: "peach", fine: "rose" } as const;
  return <Badge variant={variant[kind]}>{FEE_KIND_LABELS[kind]}</Badge>;
}

const lotsText = (n: number) => `${n.toLocaleString("es-CO")} ${n === 1 ? "lote" : "lotes"}`;

/** Botón que despliega u oculta los lotes de un grupo. */
function ToggleLots({ group, open, onToggle }: { group: FeeGroupRow; open: boolean; onToggle: () => void }) {
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-expanded={open}
      aria-label={`${open ? "Ocultar" : "Ver"} los lotes de ${formatPeriodDay(group.period)}`}
      onClick={onToggle}
    >
      <Icon aria-hidden /> {open ? "Ocultar" : "Ver lotes"}
    </Button>
  );
}

/** Cuotas de un grupo, cargadas al desplegarlo; cada una enlaza a su detalle (ajustes). */
function GroupLots({ projectId, group }: { projectId: string; group: FeeGroupRow }) {
  const [state, setState] = useState<{ items: FeeGroupItem[] } | { error: string } | null>(null);

  useEffect(() => {
    let active = true;
    void listFeeGroupItemsAction(projectId, {
      period: group.period,
      kind: group.kind,
      amount: group.amount,
      definitionId: group.definitionId,
    }).then((result) => {
      if (active) setState(result.ok ? { items: result.data } : { error: result.error });
    });
    return () => {
      active = false;
    };
  }, [projectId, group.period, group.kind, group.amount, group.definitionId]);

  if (!state) return <p className="text-sm text-muted-foreground">Cargando lotes…</p>;
  if ("error" in state) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {state.error}
      </p>
    );
  }
  return (
    <ul className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2 lg:grid-cols-3" data-testid="fee-group-lots">
      {state.items.map((fee) => (
        <li key={fee.id}>
          <Link
            href={`/admin/cuotas/${fee.id}`}
            className="flex items-baseline justify-between gap-3 rounded px-1 underline-offset-2 hover:underline"
          >
            <span className="font-semibold">
              Manzana {fee.blockNumber} · Lote {fee.lotNumber}
            </span>
            <span className="tabular-nums">
              {formatCOP(fee.adjustedAmount)}
              {fee.adjustedAmount !== fee.amount ? (
                <span className="ml-1 text-xs text-muted-foreground">(ajustada)</span>
              ) : null}
            </span>
          </Link>
          {fee.reason ? <p className="truncate px-1 text-xs text-muted-foreground">{fee.reason}</p> : null}
        </li>
      ))}
    </ul>
  );
}

/** Corregir el grupo, si se puede: editar el monto de la ordinaria o corregir la extraordinaria. */
function EditGroup({ projectId, group }: { projectId: string; group: FeeGroupRow }) {
  if (!group.editable) return null;
  if (group.kind === "ordinary") return <EditFeeMonth projectId={projectId} group={group} />;
  if (group.kind === "extraordinary") return <EditExtraordinaryFee projectId={projectId} group={group} />;
  return null;
}

/** Nota de la extraordinaria, en texto plano (React escapa el contenido: nunca se interpreta como HTML). */
function GroupNote({ note }: { note: string | null }) {
  if (!note) return null;
  return (
    <p className="mt-1 max-w-md text-xs font-normal break-words whitespace-pre-line text-muted-foreground" data-testid="fee-group-note">
      Nota: {note}
    </p>
  );
}

/** Cuotas agrupadas (ordinaria por mes, extraordinaria por definición, multa por mes y valor); cada grupo despliega sus lotes. */
export function FeesTable({
  projectId,
  canEdit,
  periods,
  rows,
  total,
  page,
}: {
  projectId: string;
  /** superadmin y admin: corregir las ordinarias y extraordinarias del mes en curso y futuras. */
  canEdit: boolean;
  /** Meses con cuotas, para el filtro. */
  periods: string[];
  rows: FeeGroupRow[];
  total: number;
  page: number;
}) {
  const { params, pending, set, setMany } = useUrlFilters();
  // `period` (enlaces antiguos) es un mes concreto.
  const legacy = params.get("period") ?? "";
  const from = params.get("from") ?? legacy;
  const to = params.get("to") ?? legacy;
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  const toggle = useCallback(
    (id: string) =>
      setExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      }),
    [],
  );

  const columns = useMemo(
    () =>
      helper.columns([
        helper.accessor("period", {
          header: "Periodo",
          cell: (i) => (
            <div>
              <span className="font-semibold">{formatPeriodDay(i.getValue())}</span>
              <GroupNote note={i.row.original.note} />
            </div>
          ),
        }),
        helper.accessor("kind", { header: "Tipo", cell: (i) => <FeeKindBadge kind={i.getValue()} /> }),
        helper.accessor("amount", {
          header: () => <span className="block text-right">Valor por lote</span>,
          cell: (i) => <span className="block text-right tabular-nums">{formatCOP(i.getValue())}</span>,
        }),
        helper.accessor("lots", {
          header: () => <span className="block text-right">Lotes</span>,
          cell: (i) => <span className="block text-right tabular-nums">{i.getValue().toLocaleString("es-CO")}</span>,
        }),
        helper.accessor("totalAmount", {
          header: () => <span className="block text-right">Total</span>,
          cell: (i) => <span className="block text-right font-semibold tabular-nums">{formatCOP(i.getValue())}</span>,
        }),
        helper.display({
          id: "expand",
          header: () => <span className="sr-only">Lotes del grupo</span>,
          cell: (i) => (
            <span className="flex items-center justify-end gap-2">
              {canEdit ? <EditGroup projectId={projectId} group={i.row.original} /> : null}
              <ToggleLots
                group={i.row.original}
                open={expanded.has(i.row.original.id)}
                onToggle={() => toggle(i.row.original.id)}
              />
            </span>
          ),
        }),
      ]),
    [expanded, toggle, canEdit, projectId],
  );

  return (
    <ServerTable
      columns={columns}
      rows={rows}
      total={total}
      page={page}
      pending={pending}
      onPageChange={(next) => set("page", String(next))}
      emptyMessage="No hay cuotas con esos filtros."
      expanded={expanded}
      renderExpanded={(group) => <GroupLots projectId={projectId} group={group} />}
      toolbar={
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <PeriodFilter
            periods={periods}
            from={from}
            to={to}
            onChange={(range) => setMany({ period: "", ...range })}
          />
          <NativeSelect aria-label="Filtrar por tipo" value={params.get("kind") ?? ""} onChange={(e) => set("kind", e.target.value)}>
            <option value="">Todos los tipos</option>
            {optionsOf(FEE_KINDS, FEE_KIND_LABELS).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </NativeSelect>
        </div>
      }
      renderCard={(group) => (
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-semibold">{formatPeriodDay(group.period)}</p>
            <p className="mb-1.5 text-sm text-muted-foreground">
              {lotsText(group.lots)} · {formatCOP(group.amount)} c/u
            </p>
            <FeeKindBadge kind={group.kind} />
            <GroupNote note={group.note} />
          </div>
          <div className="flex flex-col items-end gap-1">
            <span className="font-semibold tabular-nums">{formatCOP(group.totalAmount)}</span>
            {canEdit ? <EditGroup projectId={projectId} group={group} /> : null}
            <ToggleLots group={group} open={expanded.has(group.id)} onToggle={() => toggle(group.id)} />
          </div>
        </div>
      )}
    />
  );
}
