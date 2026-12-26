import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  GATE_ANNOUNCEMENT_MAX_ADVANCE_DAYS,
  GATE_PACKAGE_STATUS_LABELS,
  GATE_PURGED_TEXT,
  GATE_VISIT_KIND_LABELS,
  GATE_VISIT_STATUS_LABELS,
} from "@/config/gate";
import { getDb } from "@/db/client";
import { formatDateTime, formatDay, toBogotaDay } from "@/lib/dates";
import { addDays } from "@/lib/validation/gate";
import { requireResidentSession } from "@/server/auth/resident-session";
import { type AnnouncementView, getResidentGateView } from "@/server/gate";
import { requireSection } from "@/server/sections";

import { AnnouncementForm, CancelAnnouncementButton } from "./gate-forms";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Visitas y paquetes" };

const VIEW_LABELS: Record<AnnouncementView, string> = {
  scheduled: "Programado",
  in_force: "Vigente",
  ended: "Vencido",
  cancelled: "Cancelado",
};

const shown = (value: string | null) => value ?? GATE_PURGED_TEXT;

/**
 * Portal: anunciar una visita, mis anuncios, entradas recientes y mis paquetes,
 * todo del lote de la sesión y desde que el residente es el suyo.
 */
export default async function PortalGatePage() {
  requireSection("portal", "porteria");
  const session = await requireResidentSession();
  const now = new Date();
  const today = toBogotaDay(now);
  const { announcements, visits, packages } = await getResidentGateView(getDb(), session, now);

  return (
    <>
      <PageHeader title="Visitas y paquetes" description={session.lotLabel} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Anunciar una visita</CardTitle>
          </CardHeader>
          <CardContent>
            <AnnouncementForm today={today} maxDay={addDays(today, GATE_ANNOUNCEMENT_MAX_ADVANCE_DAYS)} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Mis paquetes</CardTitle>
          </CardHeader>
          <CardContent>
            {packages.length === 0 ? (
              <p className="text-sm text-muted-foreground">No tienes paquetes registrados.</p>
            ) : (
              <ul className="divide-y" aria-label="Mis paquetes">
                {packages.map((p) => (
                  <li key={p.id} className="flex items-start justify-between gap-3 py-3" data-testid="portal-gate-package">
                    <span className="min-w-0">
                      <span className="block font-medium">{shown(p.description)}</span>
                      <span className="block text-xs text-muted-foreground">
                        {p.carrier ? `${p.carrier} · ` : ""}Recibido: {formatDateTime(p.receivedAt)}
                        {p.closedAt ? ` · ${GATE_PACKAGE_STATUS_LABELS[p.status]}: ${formatDateTime(p.closedAt)}` : ""}
                        {p.recipientName ? ` · Lo recibió: ${p.recipientName}` : ""}
                      </span>
                    </span>
                    <Badge variant={p.status === "pending" ? "default" : "outline"}>{GATE_PACKAGE_STATUS_LABELS[p.status]}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Mis anuncios</CardTitle>
          </CardHeader>
          <CardContent>
            {announcements.length === 0 ? (
              <p className="text-sm text-muted-foreground">Aún no has anunciado ninguna visita.</p>
            ) : (
              <ul className="divide-y" aria-label="Mis anuncios">
                {announcements.map((a) => (
                  <li key={a.id} className="flex items-start justify-between gap-3 py-3" data-testid="portal-gate-announcement">
                    <span className="min-w-0">
                      <span className="block font-medium">
                        {GATE_VISIT_KIND_LABELS[a.kind]} · {shown(a.visitorName)}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {a.plate ? `Placa ${a.plate} · ` : ""}
                        {a.startsOn === a.endsOn ? formatDay(a.startsOn) : `${formatDay(a.startsOn)} a ${formatDay(a.endsOn)}`}
                      </span>
                      <Badge variant="outline" className="mt-1">
                        {VIEW_LABELS[a.view]}
                      </Badge>
                    </span>
                    {a.view === "in_force" || a.view === "scheduled" ? <CancelAnnouncementButton announcementId={a.id} /> : null}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Entradas recientes</CardTitle>
          </CardHeader>
          <CardContent>
            {visits.length === 0 ? (
              <p className="text-sm text-muted-foreground">Aún no hay entradas registradas para tu lote.</p>
            ) : (
              <ul className="divide-y" aria-label="Entradas recientes">
                {visits.map((v) => (
                  <li key={v.id} className="flex items-start justify-between gap-3 py-3" data-testid="portal-gate-visit">
                    <span className="min-w-0">
                      <span className="block font-medium">
                        {GATE_VISIT_KIND_LABELS[v.kind]} · {shown(v.visitorName)}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {v.plate ? `Placa ${v.plate} · ` : ""}
                        {formatDateTime(v.recordedAt)}
                        {v.exitedAt ? ` · Salió: ${formatDateTime(v.exitedAt)}` : ""}
                        {v.announced ? "" : " · No anunciada"}
                      </span>
                    </span>
                    <Badge variant="outline">{GATE_VISIT_STATUS_LABELS[v.status]}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
