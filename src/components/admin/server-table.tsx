"use client";

import { Fragment, type ReactNode } from "react";
import {
  createColumnHelper,
  rowPaginationFeature,
  rowSortingFeature,
  tableFeatures,
  useTable,
  type ColumnDef,
  type RowData,
  type SortingState,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { PAGE_SIZE } from "@/config/lots";
import { cn } from "@/lib/utils";

const features = tableFeatures({ rowPaginationFeature, rowSortingFeature });

export function serverColumns<T extends RowData>() {
  return createColumnHelper<typeof features, T>();
}

/**
 * Tabla paginada y ordenada en el servidor: recibe solo la página actual. Solo
 * se ordenan las columnas con `enableSorting: true`. En el celular cada fila se
 * muestra como tarjeta con `renderCard`. Una fila cuyo id está en `expanded`
 * muestra debajo `renderExpanded` (filas desplegables).
 */
export function ServerTable<T extends { id: string }>({
  columns,
  rows,
  total,
  page,
  onPageChange,
  pending,
  renderCard,
  emptyMessage,
  toolbar,
  sorting = [],
  onSortingChange,
  expanded,
  renderExpanded,
}: {
  columns: ColumnDef<typeof features, T>[];
  rows: T[];
  total: number;
  /** Desde 1. */
  page: number;
  onPageChange: (page: number) => void;
  pending: boolean;
  renderCard: (row: T) => ReactNode;
  emptyMessage: string;
  /** Búsqueda y filtros sobre la tabla (opcional). */
  toolbar?: ReactNode;
  sorting?: SortingState;
  onSortingChange?: (sorting: SortingState) => void;
  /** Ids de las filas desplegadas. */
  expanded?: ReadonlySet<string>;
  /** Contenido bajo una fila desplegada (tabla y tarjeta). */
  renderExpanded?: (row: T) => ReactNode;
}) {
  const pagination = { pageIndex: page - 1, pageSize: PAGE_SIZE };
  const table = useTable({
    features,
    columns,
    data: rows,
    getRowId: (row) => row.id,
    manualPagination: true,
    manualSorting: true,
    defaultColumn: { enableSorting: false, sortDescFirst: false },
    rowCount: total,
    state: { pagination, sorting },
    onSortingChange: (updater) => {
      onSortingChange?.(typeof updater === "function" ? updater(sorting) : updater);
    },
    onPaginationChange: (updater) => {
      const next = typeof updater === "function" ? updater(pagination) : updater;
      onPageChange(next.pageIndex + 1);
    },
  });
  const pageRows = table.getRowModel().rows;

  return (
    <div className="rounded-2xl border bg-card" aria-busy={pending}>
      {toolbar ? <div className="border-b p-4">{toolbar}</div> : null}
      <div className={cn("transition-opacity", pending && "opacity-60")}>
        {pageRows.length === 0 ? (
          <p className="p-10 text-center text-sm text-muted-foreground">{emptyMessage}</p>
        ) : (
          <>
            <div className="hidden md:block">
              <Table>
                <TableHeader>
                  {table.getHeaderGroups().map((group) => (
                    <TableRow key={group.id} className="hover:bg-transparent">
                      {group.headers.map((header) => {
                        const sorted = header.column.getIsSorted();
                        const canSort = header.column.getCanSort() && !pending;
                        const content = header.isPlaceholder ? null : (
                          <table.FlexRender header={header} />
                        );
                        return (
                          <TableHead
                            key={header.id}
                            className="first:pl-5 last:pr-5"
                            aria-sort={
                              header.column.getCanSort()
                                ? sorted === "asc"
                                  ? "ascending"
                                  : sorted === "desc"
                                    ? "descending"
                                    : "none"
                                : undefined
                            }
                          >
                            {header.column.getCanSort() ? (
                              <button
                                type="button"
                                className="-ml-1 inline-flex items-center gap-1 rounded px-1 font-semibold max-lg:min-h-11 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60"
                                disabled={!canSort}
                                onClick={header.column.getToggleSortingHandler()}
                              >
                                {content}
                                {sorted === "asc" ? (
                                  <ArrowUp className="size-3.5" aria-hidden />
                                ) : sorted === "desc" ? (
                                  <ArrowDown className="size-3.5" aria-hidden />
                                ) : (
                                  <ArrowUpDown className="size-3.5 opacity-50" aria-hidden />
                                )}
                              </button>
                            ) : (
                              content
                            )}
                          </TableHead>
                        );
                      })}
                    </TableRow>
                  ))}
                </TableHeader>
                <TableBody>
                  {pageRows.map((row) => (
                    <Fragment key={row.id}>
                      <TableRow>
                        {row.getAllCells().map((cell) => (
                          <TableCell key={cell.id} className="first:pl-5 last:pr-5">
                            <table.FlexRender cell={cell} />
                          </TableCell>
                        ))}
                      </TableRow>
                      {renderExpanded && expanded?.has(row.id) ? (
                        <TableRow className="bg-muted/40 hover:bg-muted/40">
                          <TableCell colSpan={row.getAllCells().length} className="px-5 py-3">
                            {renderExpanded(row.original)}
                          </TableCell>
                        </TableRow>
                      ) : null}
                    </Fragment>
                  ))}
                </TableBody>
              </Table>
            </div>
            <ul className="divide-y md:hidden">
              {pageRows.map((row) => (
                <li key={row.id} className="p-4">
                  {renderCard(row.original)}
                  {renderExpanded && expanded?.has(row.id) ? (
                    <div className="mt-3 rounded-xl bg-muted/40 p-3">{renderExpanded(row.original)}</div>
                  ) : null}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      <div className="flex items-center justify-between gap-3 border-t p-4 text-sm text-muted-foreground">
        <p>
          {total.toLocaleString("es-CO")} {total === 1 ? "resultado" : "resultados"}
        </p>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="icon"
            aria-label="Página anterior"
            disabled={!table.getCanPreviousPage() || pending}
            onClick={() => table.previousPage()}
          >
            <ChevronLeft />
          </Button>
          <span className="whitespace-nowrap">
            {page} de {Math.max(table.getPageCount(), 1)}
          </span>
          <Button
            variant="outline"
            size="icon"
            aria-label="Página siguiente"
            disabled={!table.getCanNextPage() || pending}
            onClick={() => table.nextPage()}
          >
            <ChevronRight />
          </Button>
        </div>
      </div>
    </div>
  );
}
