import Link from "next/link";
import { ChevronLeft, ChevronRight, Plus, Search } from "lucide-react";

import { CircularStatusBadge, ImportantBadge } from "@/components/circulars/circular-ui";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { audienceLabel, CIRCULAR_STATUS_LABELS, CIRCULAR_STATUSES, circularLabel } from "@/config/circulars";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatDate } from "@/lib/dates";
import { circularFiltersSchema } from "@/lib/validation/circulars";
import { requireProjectSession } from "@/server/auth/staff-session";
import { listStaffCirculars, type StaffCircularItem } from "@/server/circulars";
import { requireSection } from "@/server/sections";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Circulares" };

function dateText(c: StaffCircularItem): string {
  if (c.status === "draft") return `Creada el ${formatDate(c.createdAt)}`;
  if (c.status === "withdrawn" && c.withdrawnAt) return `Publicada el ${formatDate(c.publishedAt ?? c.createdAt)} · Retirada el ${formatDate(c.withdrawnAt)}`;
  return `Publicada el ${formatDate(c.publishedAt ?? c.createdAt)}`;
}

export default async function AdminCircularsPage({ searchParams }: PageProps<"/admin/circulares">) {
  requireSection("admin", "circulares");
  const session = await requireProjectSession();
  const filters = circularFiltersSchema.parse(await searchParams);
  const { rows, total, page, pages } = await listStaffCirculars(getDb(), session, filters);
  const canWrite = hasRole(session.role, WRITE_ROLES);
  const href = (n: number) => {
    const next = new URLSearchParams();
    if (filters.status) next.set("status", filters.status);
    next.set("page", String(n));
    return `/admin/circulares?${next}`;
  };

  return (
    <>
      <PageHeader
        title="Circulares"
        description="Comunicados para los residentes en el portal."
        actions={
          canWrite ? (
            <Button asChild>
              <Link href="/admin/circulares/nueva">
                <Plus /> Nueva circular
              </Link>
            </Button>
          ) : null
        }
      />

      <form method="get" action="/admin/circulares" aria-label="Filtrar circulares" className="mb-4 flex flex-wrap items-end gap-3">
        <div className="grid min-w-40 gap-1.5">
          <Label htmlFor="circular-status">Estado</Label>
          <NativeSelect id="circular-status" name="status" defaultValue={filters.status ?? ""}>
            <option value="">Todos</option>
            {CIRCULAR_STATUSES.map((s) => (
              <option key={s} value={s}>
                {CIRCULAR_STATUS_LABELS[s]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <Button type="submit">
          <Search /> Filtrar
        </Button>
      </form>

      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No hay circulares con ese filtro.</p>
          ) : (
            <ul className="divide-y" aria-label="Circulares">
              {rows.map((c) => (
                <li key={c.id}>
                  <Link
                    href={`/admin/circulares/${c.id}`}
                    className="flex flex-col gap-1 py-3 underline-offset-4 hover:underline sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                    data-testid="circular-row"
                  >
                    <span className="min-w-0">
                      <span className="block font-medium">{c.number === null ? "Sin número (borrador)" : circularLabel(c.number)}</span>
                      <span className="block truncate text-sm">{c.title}</span>
                      <span className="block text-xs text-muted-foreground">
                        {audienceLabel(c.audience, c.blocks)} · {dateText(c)}
                      </span>
                      {c.reads ? (
                        <span className="block text-xs font-semibold" data-testid="circular-reads">
                          Leída en {c.reads.read.toLocaleString("es-CO")} de {c.reads.total.toLocaleString("es-CO")}{" "}
                          {c.reads.total === 1 ? "lote" : "lotes"}
                        </span>
                      ) : null}
                    </span>
                    <span className="flex shrink-0 flex-wrap gap-1">
                      {c.important ? <ImportantBadge /> : null}
                      <CircularStatusBadge status={c.status} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <p className="mt-2 text-xs text-muted-foreground">{total.toLocaleString("es-CO")} en total.</p>
      {pages > 1 ? (
        <nav aria-label="Páginas de circulares" className="mt-4 flex items-center justify-between gap-3 text-sm">
          {page > 1 ? (
            <Button asChild variant="outline" size="sm">
              <Link href={href(page - 1)}>
                <ChevronLeft /> Anterior
              </Link>
            </Button>
          ) : (
            <span />
          )}
          <span className="text-muted-foreground">
            Página {page} de {pages}
          </span>
          {page < pages ? (
            <Button asChild variant="outline" size="sm">
              <Link href={href(page + 1)}>
                Siguiente <ChevronRight />
              </Link>
            </Button>
          ) : (
            <span />
          )}
        </nav>
      ) : null}
    </>
  );
}
