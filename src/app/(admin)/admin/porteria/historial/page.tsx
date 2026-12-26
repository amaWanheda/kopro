import Link from "next/link";
import { ArrowLeft, ChevronLeft, ChevronRight } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import {
  GATE_AUTHORIZER_LABELS,
  GATE_PACKAGE_STATUS_LABELS,
  GATE_PORTERO_HISTORY_DAYS,
  GATE_PURGED_TEXT,
  GATE_VISIT_KIND_LABELS,
  GATE_VISIT_KINDS,
  GATE_VISIT_STATUS_LABELS,
} from "@/config/gate";
import { PAGE_SIZE } from "@/config/lots";
import { PORTERIA_READ_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatDateTime, formatDay } from "@/lib/dates";
import { type GateHistoryFilters, gateHistoryFiltersSchema } from "@/lib/validation/gate";
import { lotLabel } from "@/server/auth/resident-session";
import { requireProjectSession } from "@/server/auth/staff-session";
import { getGateHistory } from "@/server/gate";
import { requireSection } from "@/server/sections";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Historial de portería" };

/** Texto libre tal cual (React lo escapa: nunca se interpreta HTML), o el aviso de dato ya borrado. */
const shown = (value: string | null, purgedLabel = GATE_PURGED_TEXT) => value ?? purgedLabel;

function query(filters: GateHistoryFilters, page: number): string {
  const params = new URLSearchParams();
  params.set("view", filters.view);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.lot) params.set("lot", filters.lot);
  if (filters.kind) params.set("kind", filters.kind);
  if (page > 1) params.set("page", String(page));
  return `/admin/porteria/historial?${params.toString()}`;
}

/**
 * Historial de visitas y paquetes, paginado y sin teléfonos. El portero ve solo
 * los últimos 7 días; superadmin, admin y consejo, todo (lo limita el servidor).
 */
export default async function GateHistoryPage({ searchParams }: PageProps<"/admin/porteria/historial">) {
  requireSection("admin", "porteria");
  const session = await requireProjectSession(PORTERIA_READ_ROLES);
  const filters = gateHistoryFiltersSchema.parse(await searchParams);
  const history = await getGateHistory(getDb(), session, filters);
  const pages = Math.max(1, Math.ceil(history.total / PAGE_SIZE));

  return (
    <>
      <PageHeader
        title="Historial"
        description={`Portería · ${session.projectName}`}
        actions={
          <Button asChild variant="outline" size="lg">
            <Link href="/admin/porteria">
              <ArrowLeft /> Portería
            </Link>
          </Button>
        }
      />
      {history.limitedFrom ? (
        <p className="mb-4 text-sm text-muted-foreground">Ves los últimos {GATE_PORTERO_HISTORY_DAYS} días, desde el {formatDay(history.limitedFrom)}.</p>
      ) : null}

      <form method="get" className="mb-6 grid gap-3 rounded-2xl border bg-card p-4 sm:grid-cols-3 lg:grid-cols-6" aria-label="Filtros">
        <div className="flex flex-col gap-2">
          <Label htmlFor="view">Ver</Label>
          <NativeSelect id="view" name="view" defaultValue={filters.view}>
            <option value="visitas">Visitas</option>
            <option value="paquetes">Paquetes</option>
          </NativeSelect>
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="from">Desde</Label>
          <Input id="from" name="from" type="date" defaultValue={history.from ?? ""} min={history.limitedFrom ?? undefined} />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="to">Hasta</Label>
          <Input id="to" name="to" type="date" defaultValue={filters.to ?? ""} />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="lot">Lote</Label>
          <Input id="lot" name="lot" placeholder="4-12" defaultValue={filters.lot ?? ""} maxLength={12} />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="kind">Tipo de visita</Label>
          <NativeSelect id="kind" name="kind" defaultValue={filters.kind ?? ""}>
            <option value="">Todos</option>
            {GATE_VISIT_KINDS.map((k) => (
              <option key={k} value={k}>
                {GATE_VISIT_KIND_LABELS[k]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="flex items-end">
          <Button type="submit" size="lg" className="w-full">
            Filtrar
          </Button>
        </div>
      </form>

      <p className="mb-3 text-sm text-muted-foreground">
        {history.total.toLocaleString("es-CO")} {history.view === "visitas" ? "visitas" : "paquetes"}
      </p>
      {history.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No hay registros con estos filtros.</p>
      ) : history.view === "visitas" ? (
        <ul className="grid gap-3" aria-label="Visitas">
          {history.rows.map((v) => (
            <li key={v.id} className="flex flex-col gap-1 rounded-2xl border bg-card p-4" data-testid="gate-history-visit">
              <p className="flex flex-wrap items-center gap-2 font-semibold">
                {lotLabel(v.lot.blockNumber, v.lot.lotNumber)} · {GATE_VISIT_KIND_LABELS[v.kind]}
                <Badge variant="outline">{GATE_VISIT_STATUS_LABELS[v.status]}</Badge>
              </p>
              <p>
                {shown(v.visitorName)}
                {v.plate ? ` · Placa ${v.plate}` : ""}
              </p>
              <p className="text-sm text-muted-foreground">
                {v.status === "denied" ? "Llegó" : "Entró"}: {formatDateTime(v.recordedAt)}
                {v.exitedAt ? ` · Salió: ${formatDateTime(v.exitedAt)}` : ""} ·{" "}
                {v.announced ? "Anunciada" : v.authorizedBy ? `Autorizó: ${GATE_AUTHORIZER_LABELS[v.authorizedBy].toLowerCase()}` : "No anunciada"}
              </p>
              {v.status === "denied" ? <p className="text-sm">Motivo: {shown(v.deniedReason)}</p> : null}
              {v.status === "voided" ? <p className="text-sm">Anulada: {shown(v.voidReason)}</p> : null}
            </li>
          ))}
        </ul>
      ) : (
        <ul className="grid gap-3" aria-label="Paquetes">
          {history.rows.map((p) => (
            <li key={p.id} className="flex flex-col gap-1 rounded-2xl border bg-card p-4" data-testid="gate-history-package">
              <p className="flex flex-wrap items-center gap-2 font-semibold">
                {lotLabel(p.lot.blockNumber, p.lot.lotNumber)}
                <Badge variant="outline">{GATE_PACKAGE_STATUS_LABELS[p.status]}</Badge>
              </p>
              <p>
                {shown(p.description)}
                {p.carrier ? ` · ${p.carrier}` : ""}
              </p>
              <p className="text-sm text-muted-foreground">
                Recibido: {formatDateTime(p.receivedAt)}
                {p.closedAt ? ` · ${p.status === "delivered" ? "Entregado" : "Devuelto"}: ${formatDateTime(p.closedAt)}` : ""}
              </p>
              {p.status === "delivered" ? <p className="text-sm">Lo recibió: {shown(p.recipientName)}</p> : null}
              {p.status === "returned" ? <p className="text-sm">Motivo: {shown(p.returnReason)}</p> : null}
            </li>
          ))}
        </ul>
      )}

      {pages > 1 ? (
        <nav aria-label="Páginas" className="mt-6 flex items-center justify-between gap-2">
          {filters.page > 1 ? (
            <Button asChild variant="outline" size="lg">
              <Link href={query(filters, filters.page - 1)}>
                <ChevronLeft /> Anterior
              </Link>
            </Button>
          ) : (
            <span />
          )}
          <span className="text-sm text-muted-foreground">
            Página {filters.page} de {pages}
          </span>
          {filters.page < pages ? (
            <Button asChild variant="outline" size="lg">
              <Link href={query(filters, filters.page + 1)}>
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
