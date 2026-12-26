import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import {
  MaintenanceOriginBadge,
  MaintenanceOverdueBadge,
  MaintenancePriorityBadge,
  MaintenanceStatusBadge,
} from "@/components/maintenance/maintenance-ui";
import { PlainText } from "@/components/pqr/pqr-ui";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { MAINTENANCE_PHOTO_STAGE_LABELS, MAINTENANCE_PHOTO_STAGES, maintenanceLabel } from "@/config/maintenance";
import { pqrLabel } from "@/config/pqr";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatDateTime, formatDay, todayInBogota } from "@/lib/dates";
import { requireProjectSession } from "@/server/auth/staff-session";
import { getMaintenanceOrder, isOpenStatus } from "@/server/maintenance";
import { isSectionOpen, requireSection } from "@/server/sections";

import { CancelOrderDialog, EditOrderDialog, FinishOrderForm, NoteComposer, StartOrderButton } from "../maintenance-forms";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Orden de trabajo" };

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="inline text-muted-foreground">{label}: </dt>
      <dd className="inline break-words">{children}</dd>
    </div>
  );
}

export default async function MaintenanceOrderPage({ params }: PageProps<"/admin/mantenimiento/[id]">) {
  requireSection("admin", "mantenimiento");
  const session = await requireProjectSession();
  const { id } = await params;
  const today = todayInBogota();
  // El vínculo con la PQR solo aparece con las dos secciones abiertas.
  const order = await getMaintenanceOrder(getDb(), session, id, today, { withPqr: isSectionOpen("pqr") });
  if (!order) notFound();
  const canWrite = hasRole(session.role, WRITE_ROLES);
  const open = isOpenStatus(order.status);

  return (
    <>
      <PageHeader
        title={maintenanceLabel(order.number)}
        description={order.location}
        actions={
          <Button asChild variant="outline">
            <Link href="/admin/mantenimiento">
              <ArrowLeft /> Volver
            </Link>
          </Button>
        }
      />

      <div className="flex flex-col gap-4">
        <Card>
          <CardContent className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <MaintenanceStatusBadge status={order.status} />
              {order.overdue ? <MaintenanceOverdueBadge /> : null}
              <MaintenancePriorityBadge priority={order.priority} />
              <MaintenanceOriginBadge origin={order.origin} />
            </div>
            <h2 className="text-lg font-semibold break-words">{order.title}</h2>
            <PlainText>{order.description}</PlainText>
            <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
              <Detail label="Lugar">{order.location}</Detail>
              <Detail label="Encargado">{order.assignee ?? "Sin asignar"}</Detail>
              <Detail label="Fecha prevista">{order.dueOn ? formatDay(order.dueOn) : "Sin fecha"}</Detail>
              <Detail label="Creada">
                {formatDateTime(order.createdAt)} · {order.createdByName ?? "Sistema (plan preventivo)"}
              </Detail>
              {order.planTitle ? (
                <Detail label="Plan">
                  <Link href="/admin/mantenimiento/planes" className="underline underline-offset-4">
                    {order.planTitle}
                  </Link>
                  {order.originOn ? ` · fecha del plan: ${formatDay(order.originOn)}` : ""}
                </Detail>
              ) : null}
              {order.pqr ? (
                <Detail label="PQR">
                  <Link href={`/admin/pqr/${order.pqr.id}`} className="underline underline-offset-4" data-testid="maintenance-pqr-link">
                    {pqrLabel(order.pqr.number)}
                  </Link>
                </Detail>
              ) : null}
              {order.startedAt ? <Detail label="Empezó">{formatDateTime(order.startedAt)}</Detail> : null}
              {order.closedAt ? (
                <Detail label={order.status === "done" ? "Terminada" : "Cancelada"}>
                  {formatDateTime(order.closedAt)} · {order.closedByName ?? ""}
                </Detail>
              ) : null}
            </dl>
            {canWrite && open ? (
              <div className="flex flex-wrap items-start gap-2">
                {order.status === "pending" ? <StartOrderButton projectId={session.projectId} orderId={order.id} /> : null}
                <EditOrderDialog
                  projectId={session.projectId}
                  orderId={order.id}
                  preventive={order.origin === "preventive"}
                  values={{
                    title: order.title,
                    description: order.description,
                    location: order.location,
                    priority: order.priority,
                    assignee: order.assignee,
                    dueOn: order.dueOn,
                  }}
                />
                <CancelOrderDialog projectId={session.projectId} orderId={order.id} />
              </div>
            ) : null}
          </CardContent>
        </Card>

        {order.status === "done" ? (
          <Card data-testid="maintenance-done">
            <CardContent className="flex flex-col gap-2">
              <h2 className="font-semibold">Qué se hizo · {order.doneOn ? formatDay(order.doneOn) : ""}</h2>
              <PlainText>{order.workDone ?? ""}</PlainText>
            </CardContent>
          </Card>
        ) : null}
        {order.status === "cancelled" ? (
          <Card data-testid="maintenance-cancelled">
            <CardContent className="flex flex-col gap-2">
              <h2 className="font-semibold">Motivo de la cancelación</h2>
              <PlainText>{order.cancelReason ?? ""}</PlainText>
            </CardContent>
          </Card>
        ) : null}

        {MAINTENANCE_PHOTO_STAGES.map((stage) => {
          const photos = order.photos.filter((p) => p.stage === stage);
          if (photos.length === 0) return null;
          return (
            <section key={stage} aria-label={`Fotos de ${MAINTENANCE_PHOTO_STAGE_LABELS[stage].toLowerCase()}`}>
              <h2 className="mb-2 font-semibold">{MAINTENANCE_PHOTO_STAGE_LABELS[stage]}</h2>
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {photos.map((photo) => (
                  <li key={photo.id}>
                    <a href={`/admin/mantenimiento/${order.id}/fotos/${photo.id}`} target="_blank" rel="noopener">
                      {/* La foto sale por una ruta con sesión y sin caché; no por una URL pública. */}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={`/admin/mantenimiento/${order.id}/fotos/${photo.id}`}
                        alt={`${MAINTENANCE_PHOTO_STAGE_LABELS[stage]} · foto ${photo.position}`}
                        width={photo.width}
                        height={photo.height}
                        className="aspect-square w-full rounded-xl border object-cover"
                      />
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}

        <section aria-label="Notas de avance">
          <h2 className="mb-2 font-semibold">Notas de avance</h2>
          {order.notes.length === 0 ? (
            <p className="text-sm text-muted-foreground">Sin notas.</p>
          ) : (
            <ol className="flex flex-col gap-3">
              {order.notes.map((n) => (
                <li key={n.id} className="rounded-2xl border bg-card p-4" data-testid="maintenance-note">
                  <div className="mb-2 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                    <span className="font-semibold">{n.authorName}</span>
                    <span>· {formatDateTime(n.createdAt)}</span>
                  </div>
                  <PlainText>{n.body}</PlainText>
                </li>
              ))}
            </ol>
          )}
        </section>

        {canWrite && open ? (
          <>
            <NoteComposer projectId={session.projectId} orderId={order.id} />
            <FinishOrderForm projectId={session.projectId} orderId={order.id} today={today} />
          </>
        ) : null}
        {!open ? (
          <p className="text-sm text-muted-foreground" data-testid="maintenance-closed">
            Orden cerrada: ya no cambia ni admite notas.
          </p>
        ) : null}
      </div>
    </>
  );
}
