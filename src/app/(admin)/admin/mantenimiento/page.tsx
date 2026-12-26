import Link from "next/link";
import { CalendarClock, ChevronLeft, ChevronRight, ClipboardPlus, Search } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import {
  MaintenanceOriginBadge,
  MaintenanceOverdueBadge,
  MaintenancePriorityBadge,
  MaintenanceStatusBadge,
} from "@/components/maintenance/maintenance-ui";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import {
  MAINTENANCE_ORIGIN_LABELS,
  MAINTENANCE_ORIGINS,
  MAINTENANCE_PRIORITIES,
  MAINTENANCE_PRIORITY_LABELS,
  MAINTENANCE_STATUS_LABELS,
  MAINTENANCE_STATUSES,
  MAINTENANCE_TITLE_MAX,
  maintenanceLabel,
} from "@/config/maintenance";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatDay, todayInBogota } from "@/lib/dates";
import { maintenanceFiltersSchema } from "@/lib/validation/maintenance";
import { requireProjectSession } from "@/server/auth/staff-session";
import { listMaintenanceOrders } from "@/server/maintenance";
import { requireSection } from "@/server/sections";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Mantenimiento" };

export default async function AdminMaintenancePage({ searchParams }: PageProps<"/admin/mantenimiento">) {
  requireSection("admin", "mantenimiento");
  const session = await requireProjectSession();
  const filters = maintenanceFiltersSchema.parse(await searchParams);
  const today = todayInBogota();
  const { rows, total, page, pages } = await listMaintenanceOrders(getDb(), session, filters, today);
  const canWrite = hasRole(session.role, WRITE_ROLES);
  const href = (n: number) => {
    const next = new URLSearchParams();
    if (filters.status) next.set("status", filters.status);
    if (filters.priority) next.set("priority", filters.priority);
    if (filters.origin) next.set("origin", filters.origin);
    if (filters.overdue) next.set("overdue", "1");
    if (filters.q) next.set("q", filters.q);
    next.set("page", String(n));
    return `/admin/mantenimiento?${next}`;
  };

  return (
    <>
      <PageHeader
        title="Mantenimiento"
        description="Órdenes de trabajo y mantenimientos preventivos."
        actions={
          <>
            <Button asChild variant="outline">
              <Link href="/admin/mantenimiento/planes">
                <CalendarClock /> Planes preventivos
              </Link>
            </Button>
            {canWrite ? (
              <Button asChild>
                <Link href="/admin/mantenimiento/nueva">
                  <ClipboardPlus /> Nueva orden
                </Link>
              </Button>
            ) : null}
          </>
        }
      />

      <form
        method="get"
        action="/admin/mantenimiento"
        aria-label="Filtrar órdenes"
        className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_auto_auto_auto_auto_auto] lg:items-end"
      >
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="mt-q">Número o título</Label>
          <Input id="mt-q" name="q" defaultValue={filters.q ?? ""} placeholder="Ej.: OT-15 o bomba" maxLength={MAINTENANCE_TITLE_MAX} />
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="mt-status">Estado</Label>
          <NativeSelect id="mt-status" name="status" defaultValue={filters.status ?? ""}>
            <option value="">Todos</option>
            {MAINTENANCE_STATUSES.map((s) => (
              <option key={s} value={s}>
                {MAINTENANCE_STATUS_LABELS[s]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="mt-priority">Prioridad</Label>
          <NativeSelect id="mt-priority" name="priority" defaultValue={filters.priority ?? ""}>
            <option value="">Todas</option>
            {MAINTENANCE_PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {MAINTENANCE_PRIORITY_LABELS[p]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="mt-origin">Tipo</Label>
          <NativeSelect id="mt-origin" name="origin" defaultValue={filters.origin ?? ""}>
            <option value="">Todos</option>
            {MAINTENANCE_ORIGINS.map((o) => (
              <option key={o} value={o}>
                {MAINTENANCE_ORIGIN_LABELS[o]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <label className="flex min-h-10 items-center gap-2 text-sm">
          <input type="checkbox" name="overdue" value="1" defaultChecked={filters.overdue} className="size-4 accent-primary" />
          Solo atrasadas
        </label>
        <Button type="submit">
          <Search /> Filtrar
        </Button>
      </form>

      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No hay órdenes con esos filtros.</p>
          ) : (
            <ul className="divide-y" aria-label="Órdenes de trabajo">
              {rows.map((o) => (
                <li key={o.id}>
                  <Link
                    href={`/admin/mantenimiento/${o.id}`}
                    className="flex flex-col gap-1 py-3 underline-offset-4 hover:underline sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                    data-testid="maintenance-row"
                  >
                    <span className="min-w-0">
                      <span className="block font-medium">{maintenanceLabel(o.number)}</span>
                      <span className="block truncate text-sm">{o.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {o.location}
                        {o.assignee ? ` · ${o.assignee}` : ""} · {o.dueOn ? `Prevista: ${formatDay(o.dueOn)}` : "Sin fecha prevista"}
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-wrap gap-1">
                      {o.overdue ? <MaintenanceOverdueBadge /> : null}
                      <MaintenanceStatusBadge status={o.status} />
                      <MaintenancePriorityBadge priority={o.priority} />
                      <MaintenanceOriginBadge origin={o.origin} />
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
        <nav aria-label="Páginas de órdenes" className="mt-4 flex items-center justify-between gap-3 text-sm">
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
