"use client";

import Link from "next/link";
import { useId, useMemo } from "react";

import { serverColumns, ServerTable } from "@/components/admin/server-table";
import { useUrlFilters } from "@/components/admin/use-url-filters";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { PAYMENT_RECORD_STATUS_LABELS, PAYMENT_RECORD_STATUSES } from "@/config/payments";
import { formatDate } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import type { PaymentRecord } from "@/server/payments/records";

import { PaymentStatusBadge } from "./payment-status-badge";

const helper = serverColumns<PaymentRecord>();

/** Una fecha vacía queda en la URL (`from=`): sin límite de fechas, no el mes en curso. */
const KEEP_EMPTY = ["from", "to"] as const;

const money = (value: number) => <span className="tabular-nums">{formatCOP(value)}</span>;

/** Pagos del proyecto, paginados en el servidor; filtros en la URL (fechas de Bogotá). */
export function PaymentsTable({
  rows,
  total,
  page,
  blocks,
}: {
  rows: PaymentRecord[];
  total: number;
  page: number;
  blocks: string[];
}) {
  const { params, pending, set, setLater } = useUrlFilters({ keepEmpty: KEEP_EMPTY });
  const fromId = useId();
  const toId = useId();

  const columns = useMemo(
    () =>
      helper.columns([
        helper.accessor("date", { header: "Fecha", cell: (i) => formatDate(i.getValue()) }),
        helper.accessor("blockNumber", { header: "Manzana" }),
        helper.accessor("lotNumber", { header: "Lote" }),
        helper.accessor("residentName", { header: "Residente" }),
        helper.accessor("reference", {
          header: "Referencia",
          cell: (i) => (
            <Link href={`/admin/pagos/${i.row.original.id}`} className="inline-flex min-h-11 items-center font-mono text-xs underline-offset-2 hover:underline lg:min-h-0">
              {i.getValue()}
            </Link>
          ),
        }),
        helper.accessor("amount", { header: "Monto", cell: (i) => <span className="font-semibold">{money(i.getValue())}</span> }),
        helper.accessor("capital", { header: "Capital", cell: (i) => money(i.getValue()) }),
        helper.accessor("interest", { header: "Intereses", cell: (i) => money(i.getValue()) }),
        helper.accessor("credit", { header: "Saldo a favor", cell: (i) => money(i.getValue()) }),
        helper.accessor("reservation", {
          header: "Reserva",
          cell: (i) =>
            i.row.original.zoneName ? (
              <span className="flex flex-col">
                <span>{money(i.getValue())}</span>
                <span className="text-xs text-muted-foreground">{i.row.original.zoneName}</span>
              </span>
            ) : (
              money(i.getValue())
            ),
        }),
        helper.accessor("receiptNumber", { header: "Comprobante", cell: (i) => i.getValue() ?? "—" }),
        helper.accessor("status", { header: "Estado", cell: (i) => <PaymentStatusBadge status={i.getValue()} /> }),
      ]),
    [],
  );

  return (
    <ServerTable
      columns={columns}
      rows={rows}
      total={total}
      page={page}
      pending={pending}
      onPageChange={(next) => set("page", String(next))}
      emptyMessage="No hay pagos con esos filtros."
      toolbar={
        <div className="grid grid-cols-2 items-end gap-3 lg:grid-cols-5">
          <Input
            type="search"
            aria-label="Buscar por lote o referencia"
            placeholder="Lote (12 o 4-12) o referencia"
            defaultValue={params.get("q") ?? ""}
            onChange={(e) => setLater("q", e.target.value)}
            className="col-span-2 lg:col-span-1"
          />
          {/* Etiquetas visibles: en iOS el campo de fecha vacío no muestra nada. A 320 px
              van uno debajo del otro; desde 360 px caben en dos columnas. */}
          <div role="group" aria-label="Rango de fechas" className="col-span-2 grid min-w-0 grid-cols-1 gap-3 min-[360px]:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor={fromId}>Desde</Label>
              <Input id={fromId} type="date" value={params.get("from") ?? ""} onChange={(e) => set("from", e.target.value)} />
            </div>
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label htmlFor={toId}>Hasta</Label>
              <Input id={toId} type="date" value={params.get("to") ?? ""} onChange={(e) => set("to", e.target.value)} />
            </div>
          </div>
          <NativeSelect className="max-sm:col-span-2" aria-label="Filtrar por estado" value={params.get("status") ?? ""} onChange={(e) => set("status", e.target.value)}>
            <option value="">Todo estado</option>
            {PAYMENT_RECORD_STATUSES.map((s) => (
              <option key={s} value={s}>
                {PAYMENT_RECORD_STATUS_LABELS[s]}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect className="max-sm:col-span-2" aria-label="Filtrar por manzana" value={params.get("block") ?? ""} onChange={(e) => set("block", e.target.value)}>
            <option value="">Todas las manzanas</option>
            {blocks.map((b) => (
              <option key={b} value={b}>
                Manzana {b}
              </option>
            ))}
          </NativeSelect>
        </div>
      }
      renderCard={(p) => (
        <Link href={`/admin/pagos/${p.id}`} className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-semibold">
              Manzana {p.blockNumber} · Lote {p.lotNumber}
            </p>
            <p className="truncate text-sm text-muted-foreground">
              {p.residentName} · {p.reference}
            </p>
            <p className="text-xs text-muted-foreground">
              {formatDate(p.date)}
              {p.receiptNumber === null ? "" : ` · Comprobante n.º ${p.receiptNumber}`}
            </p>
          </div>
          <div className="flex flex-col items-end gap-1">
            <span className="font-semibold">{formatCOP(p.amount)}</span>
            <PaymentStatusBadge status={p.status} />
          </div>
        </Link>
      )}
    />
  );
}
