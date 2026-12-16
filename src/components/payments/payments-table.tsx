"use client";

import { useMemo, useState } from "react";
import {
  columnFilteringFeature,
  createColumnHelper,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  filterFn_includesString,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatDate } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import { cn } from "@/lib/utils";

import {
  PaymentStatusBadge,
  paymentStatusLabels,
  type PaymentStatus,
} from "./payment-status-badge";

export type PaymentTableRow = {
  id: string;
  reference: string;
  unit: string;
  resident: string;
  /** Entero en COP. */
  amount: number;
  bank: string;
  status: PaymentStatus;
  paidAt: string;
};

const features = tableFeatures({
  columnFilteringFeature,
  globalFilteringFeature,
  rowSortingFeature,
  rowPaginationFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  filterFns: { includesString: filterFn_includesString },
  sortFns: { alphanumeric: sortFn_alphanumeric },
});

const helper = createColumnHelper<typeof features, PaymentTableRow>();

const columns = helper.columns([
  helper.accessor("reference", {
    header: "Referencia",
    cell: (info) => <span className="font-mono text-xs">{info.getValue()}</span>,
  }),
  helper.accessor("unit", {
    header: "Unidad",
    cell: (info) => <span className="font-semibold">{info.getValue()}</span>,
  }),
  helper.accessor("resident", { header: "Residente" }),
  helper.accessor("bank", { header: "Banco" }),
  helper.accessor("paidAt", {
    header: "Fecha",
    enableGlobalFilter: false,
    cell: (info) => formatDate(new Date(info.getValue())),
  }),
  helper.accessor("amount", {
    header: "Valor",
    enableGlobalFilter: false,
    cell: (info) => <span className="font-semibold">{formatCOP(info.getValue())}</span>,
  }),
  helper.accessor("status", {
    header: "Estado",
    enableGlobalFilter: false,
    cell: (info) => <PaymentStatusBadge status={info.getValue()} />,
  }),
]);

const STATUS_FILTERS: { value: PaymentStatus | "todos"; label: string }[] = [
  { value: "todos", label: "Todos" },
  { value: "aprobado", label: paymentStatusLabels.aprobado },
  { value: "pendiente", label: paymentStatusLabels.pendiente },
  { value: "rechazado", label: paymentStatusLabels.rechazado },
];

export function PaymentsTable({ data }: { data: PaymentTableRow[] }) {
  const [status, setStatus] = useState<PaymentStatus | "todos">("todos");
  const [search, setSearch] = useState("");

  const rows = useMemo(
    () => (status === "todos" ? data : data.filter((p) => p.status === status)),
    [data, status],
  );

  const table = useTable({
    features,
    columns,
    data: rows,
    state: { globalFilter: search },
    onGlobalFilterChange: (updater) =>
      setSearch((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        return typeof next === "string" ? next : "";
      }),
    globalFilterFn: "includesString",
    initialState: {
      pagination: { pageIndex: 0, pageSize: 10 },
      sorting: [{ id: "paidAt", desc: true }],
    },
  });

  const filtered = table.getFilteredRowModel().rows;
  const approvedTotal = filtered.reduce(
    (sum, r) => (r.original.status === "aprobado" ? sum + r.original.amount : sum),
    0,
  );
  const pageRows = table.getRowModel().rows;
  const { pageIndex } = table.state.pagination;
  const pageCount = Math.max(table.getPageCount(), 1);

  return (
    <div className="rounded-2xl border bg-card">
      <div className="flex flex-col gap-3 border-b p-4 md:flex-row md:items-center md:justify-between">
        <div className="relative md:w-80">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => table.setGlobalFilter(e.target.value)}
            placeholder="Buscar por unidad, referencia o banco"
            className="pl-10"
            aria-label="Buscar pagos"
          />
        </div>
        <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1" role="group" aria-label="Filtrar por estado">
          {STATUS_FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              onClick={() => setStatus(f.value)}
              aria-pressed={status === f.value}
              className={cn(
                "cursor-pointer rounded-full border px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap transition-colors",
                status === f.value
                  ? "border-transparent bg-primary text-primary-foreground"
                  : "bg-card text-muted-foreground hover:bg-muted",
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Escritorio: tabla */}
      <div className="hidden md:block">
        <Table>
          <TableHeader>
            {table.getHeaderGroups().map((group) => (
              <TableRow key={group.id} className="hover:bg-transparent">
                {group.headers.map((header) => {
                  const sorted = header.column.getIsSorted();
                  return (
                    <TableHead key={header.id} className="first:pl-5 last:pr-5">
                      {header.isPlaceholder ? null : (
                        <button
                          type="button"
                          onClick={header.column.getToggleSortingHandler()}
                          className="inline-flex cursor-pointer items-center gap-1 uppercase hover:text-foreground"
                        >
                          <table.FlexRender header={header} />
                          {sorted === "asc" ? (
                            <ArrowUp className="size-3" />
                          ) : sorted === "desc" ? (
                            <ArrowDown className="size-3" />
                          ) : (
                            <ArrowUpDown className="size-3 opacity-40" />
                          )}
                        </button>
                      )}
                    </TableHead>
                  );
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {pageRows.map((row) => (
              <TableRow key={row.id}>
                {row.getAllCells().map((cell) => (
                  <TableCell key={cell.id} className="first:pl-5 last:pr-5">
                    <table.FlexRender cell={cell} />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {/* Móvil: tarjetas */}
      <ul className="divide-y md:hidden">
        {pageRows.map(({ original: p }) => (
          <li key={p.id} className="flex items-center gap-3 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{p.unit}</p>
              <p className="truncate text-xs text-muted-foreground">
                {p.reference} · {p.bank}
              </p>
              <p className="text-xs text-muted-foreground">{formatDate(new Date(p.paidAt))}</p>
            </div>
            <div className="flex flex-col items-end gap-1">
              <span className="text-sm font-semibold">{formatCOP(p.amount)}</span>
              <PaymentStatusBadge status={p.status} />
            </div>
          </li>
        ))}
      </ul>

      {pageRows.length === 0 ? (
        <p className="px-5 py-12 text-center text-sm text-muted-foreground">
          No encontramos pagos con esos filtros.
        </p>
      ) : null}

      <div className="flex flex-col gap-3 border-t p-4 text-sm sm:flex-row sm:items-center sm:justify-between">
        <p className="text-muted-foreground">
          {filtered.length} pagos · Aprobados:{" "}
          <span className="font-semibold text-foreground">{formatCOP(approvedTotal)}</span>
        </p>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="icon"
            onClick={() => table.previousPage()}
            disabled={!table.getCanPreviousPage()}
            aria-label="Página anterior"
          >
            <ChevronLeft />
          </Button>
          <span className="min-w-24 text-center text-muted-foreground">
            Página {pageIndex + 1} de {pageCount}
          </span>
          <Button
            variant="outline"
            size="icon"
            onClick={() => table.nextPage()}
            disabled={!table.getCanNextPage()}
            aria-label="Página siguiente"
          >
            <ChevronRight />
          </Button>
        </div>
      </div>
    </div>
  );
}
