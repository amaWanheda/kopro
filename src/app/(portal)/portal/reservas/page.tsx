import { Wrench } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { rangeText, ReservationStatusBadge, WeekHours, zoneConditions } from "@/components/reservations/zone-details";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getDb } from "@/db/client";
import { formatDateTime, formatDateTimeRange, formatDay, formatTime } from "@/lib/dates";
import { agendaFiltersSchema } from "@/lib/validation/reservations";
import { requireResidentSession } from "@/server/auth/resident-session";
import { getPortalReservations } from "@/server/reservations/bookings";
import { addDays, bogotaDay, bogotaMinute, formatClock, PAID_ZONE_MESSAGE } from "@/server/reservations/schedule";
import { requireSection } from "@/server/sections";

import { CancelReservationButton, ReservationForm, type StartOption } from "./reservation-client";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Reservas" };

const durationLabel = (m: number) => (m % 60 === 0 ? `${m / 60} ${m === 60 ? "hora" : "horas"}` : m > 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} minutos`);

export default async function PortalReservationsPage({ searchParams }: PageProps<"/portal/reservas">) {
  requireSection("portal", "reservas");
  const session = await requireResidentSession();
  const { zone: zoneId, day: dayParam } = agendaFiltersSchema.parse(await searchParams);
  const now = new Date();
  const today = bogotaDay(now);
  // Proyecto, lote y residente salen de la sesión.
  const { zones, availability, mine } = await getPortalReservations(getDb(), session, { zoneId, day: dayParam }, now);
  const selected = zones.find((z) => z.id === availability?.zoneId);
  const day = availability?.day ?? today;
  const options: StartOption[] = (availability?.options ?? []).map((o) => {
    const optionDay = bogotaDay(o.start);
    return {
      day: optionDay,
      time: formatClock(bogotaMinute(o.start)),
      label: `${formatTime(o.start)}${optionDay !== day ? " (del día siguiente)" : ""}`,
      durations: o.durations.map((m) => ({ minutes: m, label: durationLabel(m) })),
    };
  });

  return (
    <>
      <PageHeader title="Reservas" description={session.lotLabel} />

      {selected && availability ? (
        <Card className="mb-6" data-testid="reservation-day">
          <CardHeader>
            <CardTitle className="break-words">
              {selected.name} · {formatDay(day)}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {!availability.window ? (
              <p className="text-sm">La zona no abre este día.</p>
            ) : (
              <>
                <ul className="flex flex-col gap-1 text-sm" aria-label="Horario del día">
                  {[
                    ...availability.free.map((f) => ({ ...f, text: "Libre" })),
                    ...availability.busy.map((b) => ({ ...b, text: b.kind === "closure" ? `Cerrada por mantenimiento: ${b.reason}` : "Ocupado" })),
                  ]
                    .sort((a, b) => a.start.getTime() - b.start.getTime())
                    .map((x) => (
                      <li key={`${x.start.toISOString()}-${x.text}`} className="flex flex-wrap gap-x-2">
                        <span className="tabular-nums">
                          {formatTime(x.start)} – {formatTime(x.end)}
                        </span>
                        <span className={x.text === "Libre" ? "font-medium text-primary" : "text-muted-foreground"}>{x.text}</span>
                      </li>
                    ))}
                </ul>
                {selected.price > 0 ? (
                  <p role="note" className="text-sm font-medium">
                    {PAID_ZONE_MESSAGE}
                  </p>
                ) : options.length === 0 ? (
                  <p className="text-sm">No quedan horarios para reservar este día.</p>
                ) : (
                  <ReservationForm key={`${selected.id}-${day}`} zoneId={selected.id} options={options} capacity={selected.capacity} />
                )}
              </>
            )}
          </CardContent>
        </Card>
      ) : null}

      <h2 className="mb-3 text-lg font-semibold">Zonas</h2>
      {zones.length === 0 ? (
        <Card className="mb-6">
          <CardContent>
            <p className="text-sm text-muted-foreground">Aún no hay zonas para reservar.</p>
          </CardContent>
        </Card>
      ) : (
        <ul className="mb-6 flex flex-col gap-4" aria-label="Zonas">
          {zones.map((zone) => (
            <li key={zone.id} data-testid="portal-zone">
              <Card>
                <CardHeader>
                  <CardTitle className="break-words">{zone.name}</CardTitle>
                  <p className="text-sm break-words whitespace-pre-line text-muted-foreground">{zone.description}</p>
                </CardHeader>
                <CardContent className="flex flex-col gap-4">
                  {zone.closures.map((c) => (
                    <p key={c.id} role="note" className="flex items-start gap-2 rounded-xl bg-butter p-3 text-sm text-butter-ink">
                      <Wrench className="mt-0.5 size-4 shrink-0" aria-hidden />
                      <span className="min-w-0 break-words">
                        {c.start <= now ? `En mantenimiento hasta el ${formatDateTime(c.end)}` : `Cerrada por mantenimiento: ${formatDateTimeRange(c.start, c.end)}`} · Motivo: {c.reason}
                      </span>
                    </p>
                  ))}
                  <div className="grid gap-4 md:grid-cols-2">
                    <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
                      {zoneConditions(zone).map((c) => (
                        <li key={c}>{c}</li>
                      ))}
                    </ul>
                    <WeekHours hours={zone.hours} />
                  </div>
                  <details className="text-sm">
                    <summary className="cursor-pointer font-medium">Reglas de uso</summary>
                    <p className="mt-2 break-words whitespace-pre-line">{zone.rules}</p>
                  </details>
                  {zone.price > 0 ? (
                    <p className="text-sm font-medium">{PAID_ZONE_MESSAGE}</p>
                  ) : (
                    <form method="get" action="/portal/reservas" className="flex flex-col gap-3 sm:flex-row sm:items-end" aria-label={`Ver horarios de ${zone.name}`}>
                      <input type="hidden" name="zone" value={zone.id} />
                      <div className="grid min-w-0 gap-1.5 sm:w-48">
                        <Label htmlFor={`day-${zone.id}`}>Día</Label>
                        <Input
                          id={`day-${zone.id}`}
                          name="day"
                          type="date"
                          min={today}
                          max={addDays(today, zone.maxAdvanceDays)}
                          defaultValue={zone.id === selected?.id ? day : today}
                        />
                      </div>
                      <Button type="submit" variant="outline">
                        Ver horarios
                      </Button>
                    </form>
                  )}
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}

      <h2 className="mb-3 text-lg font-semibold">Mis reservas</h2>
      <Card>
        <CardContent>
          {mine.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aún no tienes reservas.</p>
          ) : (
            <ul className="divide-y" aria-label="Mis reservas">
              {mine.map((r) => (
                <li key={r.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between" data-testid="my-reservation">
                  <div className="min-w-0">
                    <p className="font-medium break-words">{r.zoneName}</p>
                    <p className="text-sm break-words">{rangeText(r.start, r.end)}</p>
                    <p className="text-sm text-muted-foreground">
                      {r.attendees} {r.attendees === 1 ? "persona" : "personas"}
                    </p>
                    {r.reason ? <p className="text-sm break-words">Motivo: {r.reason}</p> : null}
                    <div className="mt-1">
                      <ReservationStatusBadge status={r.status} />
                    </div>
                    {r.canCancel ? <p className="mt-1 text-xs text-muted-foreground">Puedes cancelarla hasta el {formatDateTime(r.cancelUntil)}</p> : null}
                  </div>
                  {r.canCancel ? <CancelReservationButton reservationId={r.id} /> : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </>
  );
}
