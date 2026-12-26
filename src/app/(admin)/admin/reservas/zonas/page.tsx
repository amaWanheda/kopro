import Link from "next/link";
import { ChevronLeft } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import {
  WeekHours,
  zoneConditions,
} from "@/components/reservations/zone-details";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ZONE_STATUS_LABELS } from "@/config/reservations";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatDateTimeRange } from "@/lib/dates";
import { requireProjectSession } from "@/server/auth/staff-session";
import { formatClock } from "@/server/reservations/schedule";
import { listZonesForStaff } from "@/server/reservations/zones";
import { requireSection } from "@/server/sections";

import {
  ClosureForm,
  EndClosureButton,
  ZoneForm,
  type ZoneFormValues,
  ZoneStatusButton,
} from "../reservation-forms";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Zonas de reserva" };

export default async function ReservationZonesPage() {
  requireSection("admin", "reservas");
  const session = await requireProjectSession();
  const now = new Date();
  const zones = await listZonesForStaff(getDb(), session, now);
  const canWrite = hasRole(session.role, WRITE_ROLES);

  return (
    <>
      <PageHeader
        title="Zonas de reserva"
        description="Zonas comunes que los residentes pueden reservar y sus condiciones."
        actions={
          <>
            <Button asChild variant="outline">
              <Link href="/admin/reservas">
                <ChevronLeft /> Agenda
              </Link>
            </Button>
            {canWrite ? (
              <ZoneForm projectId={session.projectId} zone={null} />
            ) : null}
          </>
        }
      />
      {zones.length === 0 ? (
        <Card>
          <CardContent>
            <p className="text-sm text-muted-foreground">Aún no hay zonas.</p>
          </CardContent>
        </Card>
      ) : (
        <ul className="flex flex-col gap-4" aria-label="Zonas">
          {zones.map((zone) => {
            const values: ZoneFormValues = {
              id: zone.id,
              name: zone.name,
              description: zone.description,
              rules: zone.rules,
              capacity: zone.capacity,
              minDurationMinutes: zone.minDurationMinutes,
              maxDurationMinutes: zone.maxDurationMinutes,
              bufferMinutes: zone.bufferMinutes,
              minAdvanceHours: zone.minAdvanceHours,
              maxAdvanceDays: zone.maxAdvanceDays,
              maxFuturePerLot: zone.maxFuturePerLot,
              cancelHoursBefore: zone.cancelHoursBefore,
              requiresApproval: zone.requiresApproval,
              allowDelinquent: zone.allowDelinquent,
              price: zone.price,
              hours: zone.hours.map((h) => ({
                weekday: h.weekday,
                opens: formatClock(h.opensMinute),
                closes: formatClock(h.closesMinute),
              })),
            };
            return (
              <li key={zone.id} data-testid="reservation-zone">
                <Card>
                  <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <CardTitle className="break-words">{zone.name}</CardTitle>
                      <p className="mt-1 text-sm break-words whitespace-pre-line text-muted-foreground">
                        {zone.description}
                      </p>
                    </div>
                    <Badge
                      variant={zone.status === "active" ? "mint" : "secondary"}
                    >
                      {ZONE_STATUS_LABELS[zone.status]}
                    </Badge>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-4">
                    <div className="grid gap-4 md:grid-cols-2">
                      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
                        {zoneConditions(zone).map((c) => (
                          <li key={c}>{c}</li>
                        ))}
                      </ul>
                      <WeekHours hours={zone.hours} />
                    </div>
                    <details className="text-sm">
                      <summary className="cursor-pointer font-medium">
                        Reglas de uso
                      </summary>
                      <p className="mt-2 break-words whitespace-pre-line">
                        {zone.rules}
                      </p>
                    </details>
                    {zone.closures.length > 0 ? (
                      <ul
                        className="flex flex-col gap-2"
                        aria-label={`Cierres de ${zone.name}`}
                      >
                        {zone.closures.map((c) => (
                          <li
                            key={c.id}
                            className="flex flex-col gap-2 rounded-xl bg-butter p-3 text-sm text-butter-ink sm:flex-row sm:items-center sm:justify-between"
                          >
                            <span className="min-w-0 break-words">
                              {c.start <= now
                                ? "En mantenimiento"
                                : "Mantenimiento programado"}
                              : {formatDateTimeRange(c.start, c.end)} · Motivo:{" "}
                              {c.reason}
                            </span>
                            {canWrite ? (
                              <EndClosureButton
                                projectId={session.projectId}
                                closureId={c.id}
                              />
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {canWrite ? (
                      <div className="flex flex-wrap gap-2">
                        <ZoneForm projectId={session.projectId} zone={values} />
                        <ZoneStatusButton
                          projectId={session.projectId}
                          zoneId={zone.id}
                          active={zone.status === "active"}
                        />
                        <ClosureForm
                          projectId={session.projectId}
                          zoneId={zone.id}
                          zoneName={zone.name}
                        />
                      </div>
                    ) : null}
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
