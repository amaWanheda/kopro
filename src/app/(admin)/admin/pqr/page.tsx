import Link from "next/link";
import { ChevronLeft, ChevronRight, Search, TriangleAlert } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { PqrOverdueBadge, PqrStatusBadge } from "@/components/pqr/pqr-ui";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { PQR_STATUS_LABELS, PQR_STATUSES, PQR_TYPE_LABELS, PQR_TYPES, pqrLabel } from "@/config/pqr";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatDay, todayInBogota } from "@/lib/dates";
import { pqrFiltersSchema } from "@/lib/validation/pqr";
import { requireProjectSession } from "@/server/auth/staff-session";
import { getPqrSettings, listStaffPqrs } from "@/server/pqr";
import { requireSection } from "@/server/sections";

import { PqrSettingsForm } from "./pqr-forms";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "PQR" };

export default async function AdminPqrPage({ searchParams }: PageProps<"/admin/pqr">) {
  requireSection("admin", "pqr");
  const session = await requireProjectSession();
  const filters = pqrFiltersSchema.parse(await searchParams);
  const today = todayInBogota();
  const db = getDb();
  const [{ rows, total, page, pages }, settings] = await Promise.all([
    listStaffPqrs(db, session, filters, today),
    getPqrSettings(db, session),
  ]);
  const canWrite = hasRole(session.role, WRITE_ROLES);
  const href = (n: number) => {
    const next = new URLSearchParams();
    if (filters.status) next.set("status", filters.status);
    if (filters.type) next.set("type", filters.type);
    if (filters.overdue) next.set("overdue", "1");
    if (filters.q) next.set("q", filters.q);
    next.set("page", String(n));
    return `/admin/pqr?${next}`;
  };

  return (
    <>
      <PageHeader title="PQR" description="Peticiones, quejas y reclamos de los residentes." />

      <Card className="mb-6">
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <CardTitle>Plazo de respuesta</CardTitle>
          {canWrite ? <PqrSettingsForm projectId={session.projectId} responseDays={settings.responseDays} /> : null}
        </CardHeader>
        <CardContent>
          <p className="text-sm" data-testid="pqr-response-days">
            <strong>{settings.responseDays} días calendario</strong> desde el día siguiente a la creación. Una PQR sin respuesta
            después de su fecha límite se marca «Vencida».
          </p>
        </CardContent>
      </Card>

      <form method="get" action="/admin/pqr" aria-label="Filtrar PQR" className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_auto_auto_auto_auto] lg:items-end">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="pqr-q">Número o lote</Label>
          <Input id="pqr-q" name="q" defaultValue={filters.q ?? ""} placeholder="Ej.: PQR-12 o 4-12" maxLength={40} />
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="pqr-status">Estado</Label>
          <NativeSelect id="pqr-status" name="status" defaultValue={filters.status ?? ""}>
            <option value="">Todos</option>
            {PQR_STATUSES.map((s) => (
              <option key={s} value={s}>
                {PQR_STATUS_LABELS[s]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="pqr-type">Tipo</Label>
          <NativeSelect id="pqr-type" name="type" defaultValue={filters.type ?? ""}>
            <option value="">Todos</option>
            {PQR_TYPES.map((t) => (
              <option key={t} value={t}>
                {PQR_TYPE_LABELS[t]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <label className="flex min-h-10 items-center gap-2 text-sm">
          <input type="checkbox" name="overdue" value="1" defaultChecked={filters.overdue} className="size-4 accent-primary" />
          Solo vencidas
        </label>
        <Button type="submit">
          <Search /> Filtrar
        </Button>
      </form>

      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No hay PQR con esos filtros.</p>
          ) : (
            <ul className="divide-y" aria-label="PQR">
              {rows.map((p) => (
                <li key={p.id}>
                  <Link
                    href={`/admin/pqr/${p.id}`}
                    className="flex flex-col gap-1 py-3 underline-offset-4 hover:underline sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                    data-testid="pqr-row"
                  >
                    <span className="min-w-0">
                      <span className="block font-medium">
                        {pqrLabel(p.number)} · {PQR_TYPE_LABELS[p.type]}
                      </span>
                      <span className="block truncate text-sm">{p.subject}</span>
                      <span className="block text-xs text-muted-foreground">
                        Manzana {p.blockNumber} · Lote {p.lotNumber} · Fecha límite: {formatDay(p.dueOn)}
                      </span>
                      {p.residentLeft ? (
                        <span className="mt-1 flex items-center gap-1 text-xs text-butter-ink">
                          <TriangleAlert className="size-3" aria-hidden /> El residente ya no está en el lote
                        </span>
                      ) : null}
                    </span>
                    <span className="flex shrink-0 flex-wrap gap-1">
                      {p.overdue ? <PqrOverdueBadge /> : null}
                      <PqrStatusBadge status={p.status} />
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
        <nav aria-label="Páginas de PQR" className="mt-4 flex items-center justify-between gap-3 text-sm">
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
