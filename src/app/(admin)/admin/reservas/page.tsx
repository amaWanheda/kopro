import Link from "next/link";
import { ChevronLeft, ChevronRight, MapPin, TriangleAlert } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import {
  rangeText,
  ReservationStatusBadge,
} from "@/components/reservations/zone-details";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import {
  RESERVATION_REFUND_ORIGIN_LABELS,
  REFUND_METHOD_LABELS,
} from "@/config/reservations";
import {
  formatDateTime,
  formatDateTimeRange,
  formatDay,
  formatTime,
  toBogotaDay,
} from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import { agendaFiltersSchema } from "@/lib/validation/reservations";
import { requireProjectSession } from "@/server/auth/staff-session";
import {
  getStaffAgenda,
  listUpcomingForStaff,
  type StaffReservation,
} from "@/server/reservations/bookings";
import { addDays, bogotaDay } from "@/server/reservations/schedule";
import {
  listReservationRefunds,
  type ReservationRefundRow,
} from "@/server/reservations/refunds";
import { listZonesForStaff } from "@/server/reservations/zones";
import { requireSection } from "@/server/sections";

import {
  ApproveButton,
  ReasonButton,
  RecordRefundButton,
} from "./reservation-forms";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Reservas" };

export default async function ReservationsPage({
  searchParams,
}: PageProps<"/admin/reservas">) {
  requireSection("admin", "reservas");
  const session = await requireProjectSession();
  const { zone: zoneParam, day: dayParam } = agendaFiltersSchema.parse(
    await searchParams,
  );
  const now = new Date();
  const db = getDb();
  const [zones, upcoming, refunds] = await Promise.all([
    listZonesForStaff(db, session, now),
    listUpcomingForStaff(db, session, now),
    listReservationRefunds(db, session),
  ]);
  const selected = zones.find((z) => z.id === zoneParam) ?? zones[0];
  const day = dayParam ?? toBogotaDay(now);
  const agenda = selected
    ? await getStaffAgenda(db, session, selected.id, day, now)
    : null;
  const canWrite = hasRole(session.role, WRITE_ROLES);
  const pending = upcoming.filter((r) => r.status === "pending");
  const pendingRefunds = refunds.filter((r) => r.status === "pending");
  const resolvedRefunds = refunds.filter((r) => r.status !== "pending");
  const left = upcoming.filter((r) => r.residentLeft);
  const dayHref = (d: string) =>
    `/admin/reservas?${new URLSearchParams({ ...(selected ? { zone: selected.id } : {}), day: d })}`;

  return (
    <>
      <PageHeader
        title="Reservas"
        description="Agenda de las zonas comunes y reservas por aprobar."
        actions={
          <Button asChild variant="outline">
            <Link href="/admin/reservas/zonas">
              <MapPin /> Zonas
            </Link>
          </Button>
        }
      />

      <h2 className="mb-3 text-lg font-semibold">Pendientes por aprobar</h2>
      <Card className="mb-6">
        <CardContent>
          {pending.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No hay reservas pendientes.
            </p>
          ) : (
            <ReservationList
              items={pending}
              projectId={session.projectId}
              canWrite={canWrite}
              label="Pendientes por aprobar"
              showZone
            />
          )}
        </CardContent>
      </Card>

      <h2 id="devoluciones" className="mb-3 scroll-mt-20 text-lg font-semibold">
        Devoluciones pendientes
      </h2>
      <Card className="mb-6">
        <CardContent className="flex flex-col gap-4">
          {pendingRefunds.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No hay devoluciones pendientes.
            </p>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                Haz la devolución fuera de Kopro y regístrala aquí: al
                registrarla se emite la nota crédito. Total pendiente:{" "}
                <span className="font-semibold text-foreground">
                  {formatCOP(
                    pendingRefunds.reduce((sum, r) => sum + r.amount, 0),
                  )}
                </span>
              </p>
              <RefundList
                items={pendingRefunds}
                projectId={session.projectId}
                canWrite={canWrite}
                today={toBogotaDay(now)}
                label="Devoluciones pendientes"
              />
            </>
          )}
          {resolvedRefunds.length > 0 ? (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium">
                Últimas devoluciones registradas
              </summary>
              <RefundList
                items={resolvedRefunds}
                projectId={session.projectId}
                canWrite={false}
                today={toBogotaDay(now)}
                label="Últimas devoluciones registradas"
              />
            </details>
          ) : null}
        </CardContent>
      </Card>

      {left.length > 0 ? (
        <>
          <h2 className="mb-3 flex items-center gap-2 text-lg font-semibold">
            <TriangleAlert className="size-5 text-destructive" aria-hidden />{" "}
            Residentes que ya no están en el lote
          </h2>
          <p className="mb-3 text-sm text-muted-foreground">
            Estas reservas futuras las hizo un residente que ya no está en el
            lote. Decide si se mantienen o se cancelan.
          </p>
          <Card className="mb-6">
            <CardContent>
              <ReservationList
                items={left}
                projectId={session.projectId}
                canWrite={canWrite}
                label="Reservas de residentes que ya no están en el lote"
                showZone
              />
            </CardContent>
          </Card>
        </>
      ) : null}

      <h2 className="mb-3 text-lg font-semibold">Agenda</h2>
      {zones.length === 0 ? (
        <Card>
          <CardContent>
            <p className="text-sm text-muted-foreground">
              Aún no hay zonas.{" "}
              {canWrite ? (
                <Link
                  href="/admin/reservas/zonas"
                  className="underline underline-offset-4"
                >
                  Crea la primera
                </Link>
              ) : null}
            </p>
          </CardContent>
        </Card>
      ) : (
        <>
          <form
            method="get"
            action="/admin/reservas"
            className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end"
            aria-label="Elegir zona y fecha"
          >
            <div className="grid min-w-0 flex-1 gap-1.5">
              <Label htmlFor="agenda-zone">Zona</Label>
              <NativeSelect
                id="agenda-zone"
                name="zone"
                defaultValue={selected?.id}
              >
                {zones.map((z) => (
                  <option key={z.id} value={z.id}>
                    {z.name}
                    {z.status === "inactive" ? " (inactiva)" : ""}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="grid min-w-0 gap-1.5 sm:w-48">
              <Label htmlFor="agenda-day">Fecha</Label>
              <Input
                id="agenda-day"
                name="day"
                type="date"
                defaultValue={day}
              />
            </div>
            <Button type="submit">Ver agenda</Button>
          </form>

          {agenda ? (
            <Card>
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
                <CardTitle className="min-w-0 break-words">
                  {agenda.zone.name} · {formatDay(agenda.day)}
                </CardTitle>
                <nav aria-label="Cambiar de día" className="flex gap-2">
                  <Button asChild variant="outline" size="sm">
                    <Link
                      href={dayHref(addDays(day, -1))}
                      aria-label="Día anterior"
                    >
                      <ChevronLeft />
                    </Link>
                  </Button>
                  <Button asChild variant="outline" size="sm">
                    <Link
                      href={dayHref(addDays(day, 1))}
                      aria-label="Día siguiente"
                    >
                      <ChevronRight />
                    </Link>
                  </Button>
                </nav>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <p className="text-sm" data-testid="agenda-window">
                  {agenda.window
                    ? `Abierta de ${formatTime(agenda.window.start)} a ${formatTime(agenda.window.end)}${bogotaDay(agenda.window.end) !== day ? " del día siguiente" : ""}.`
                    : "Cerrada este día."}
                </p>
                {agenda.closures.map((c) => (
                  <p
                    key={c.id}
                    role="note"
                    className="rounded-xl bg-butter p-3 text-sm text-butter-ink"
                  >
                    En mantenimiento: {formatDateTimeRange(c.start, c.end)} ·
                    Motivo: {c.reason}
                  </p>
                ))}
                {agenda.reservations.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No hay reservas este día.
                  </p>
                ) : (
                  <ReservationList
                    items={agenda.reservations}
                    projectId={session.projectId}
                    canWrite={canWrite}
                    label="Reservas del día"
                  />
                )}
              </CardContent>
            </Card>
          ) : null}
        </>
      )}
    </>
  );
}

function ReservationList({
  items,
  projectId,
  canWrite,
  label,
  showZone = false,
}: {
  items: readonly StaffReservation[];
  projectId: string;
  canWrite: boolean;
  label: string;
  showZone?: boolean;
}) {
  return (
    <ul className="divide-y" aria-label={label}>
      {items.map((r) => (
        <li
          key={r.id}
          className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between"
          data-testid="staff-reservation"
        >
          <div className="min-w-0">
            <p className="font-medium break-words">
              {showZone ? `${r.zoneName} · ` : ""}
              {rangeText(r.start, r.end)}
            </p>
            <p className="text-sm break-words text-muted-foreground">
              Manzana {r.blockNumber} · Lote {r.lotNumber} · {r.residentName} ·{" "}
              {r.attendees} {r.attendees === 1 ? "persona" : "personas"}
            </p>
            {r.price > 0 ? (
              <p className="text-sm">
                Valor: {formatCOP(r.price)}
                {r.paid ? " · Pagada" : ""}
              </p>
            ) : null}
            {r.payUntil ? (
              <p className="text-sm">
                Plazo para pagar: hasta el {formatDateTime(r.payUntil)}
              </p>
            ) : null}
            {r.reason ? (
              <p className="text-sm break-words">Motivo: {r.reason}</p>
            ) : null}
            <div className="mt-1 flex flex-wrap gap-2">
              <ReservationStatusBadge status={r.status} />
              {r.refunds.map((f, i) =>
                f.status === "pending" ? (
                  <Badge key={i} variant="butter">
                    Devolución pendiente
                  </Badge>
                ) : f.status === "done" && f.refundedOn ? (
                  <Badge key={i} variant="secondary">
                    Devuelta el {formatDay(f.refundedOn)}
                  </Badge>
                ) : null,
              )}
              {r.residentLeft &&
              (r.status === "pending" || r.status === "confirmed") ? (
                <Badge variant="rose">El residente ya no está en el lote</Badge>
              ) : null}
            </div>
          </div>
          {canWrite && (r.canDecide || r.canCancel) ? (
            <div className="flex flex-wrap gap-2 sm:shrink-0">
              {r.canDecide ? (
                <>
                  <ApproveButton projectId={projectId} reservationId={r.id} />
                  <ReasonButton
                    projectId={projectId}
                    reservationId={r.id}
                    decision="reject"
                  />
                </>
              ) : (
                <ReasonButton
                  projectId={projectId}
                  reservationId={r.id}
                  decision="cancel"
                  refundText={
                    r.status === "confirmed" && r.paid
                      ? formatCOP(r.price)
                      : undefined
                  }
                />
              )}
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function RefundList({
  items,
  projectId,
  canWrite,
  today,
  label,
}: {
  items: readonly ReservationRefundRow[];
  projectId: string;
  canWrite: boolean;
  today: string;
  label: string;
}) {
  return (
    <ul className="divide-y" aria-label={label}>
      {items.map((r) => (
        <li
          key={r.id}
          className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between"
          data-testid="reservation-refund"
        >
          <div className="min-w-0">
            <p className="font-medium break-words">
              {formatCOP(r.amount)} · {r.zoneName} ·{" "}
              {formatDateTime(r.reservationStart)}
            </p>
            <p className="text-sm break-words text-muted-foreground">
              Manzana {r.blockNumber} · Lote {r.lotNumber} ·{" "}
              {RESERVATION_REFUND_ORIGIN_LABELS[r.origin]}
            </p>
            <p className="text-sm break-all text-muted-foreground">
              Pago del {formatDateTime(r.paidAt)} · Ref. {r.paymentReference}
            </p>
            {r.status === "done" && r.refundedOn ? (
              <p className="text-sm">
                Devuelta el {formatDay(r.refundedOn)}
                {r.method ? ` · ${REFUND_METHOD_LABELS[r.method]}` : ""}
                {r.reference ? ` · Ref. ${r.reference}` : ""}
              </p>
            ) : null}
            {r.status === "not_needed" ? (
              <p className="text-sm break-words">
                No se necesitó:{" "}
                {r.note ?? "el pago se revirtió en la pasarela."}
              </p>
            ) : null}
          </div>
          {canWrite && r.status === "pending" ? (
            <div className="sm:shrink-0">
              <RecordRefundButton
                projectId={projectId}
                refundId={r.id}
                amountText={formatCOP(r.amount)}
                paidOn={r.paidOn}
                today={today}
              />
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
