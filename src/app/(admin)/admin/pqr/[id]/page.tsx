import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, ClipboardPlus, EyeOff, TriangleAlert, Wrench } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { MaintenanceStatusBadge } from "@/components/maintenance/maintenance-ui";
import { MessageBubble, PqrOverdueBadge, PqrStatusBadge } from "@/components/pqr/pqr-ui";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { maintenanceLabel } from "@/config/maintenance";
import { PQR_TYPE_LABELS, pqrLabel } from "@/config/pqr";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatDateTime, formatDay, todayInBogota } from "@/lib/dates";
import { requireProjectSession } from "@/server/auth/staff-session";
import { listPqrOrders } from "@/server/maintenance";
import { getStaffPqr } from "@/server/pqr";
import { isSectionOpen, requireSection } from "@/server/sections";

import { ClosePqrButton, PqrComposer, StartPqrButton } from "../pqr-forms";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "PQR" };

export default async function AdminPqrDetailPage({ params }: PageProps<"/admin/pqr/[id]">) {
  requireSection("admin", "pqr");
  const session = await requireProjectSession();
  const { id } = await params;
  const db = getDb();
  const pqr = await getStaffPqr(db, session, id, todayInBogota());
  if (!pqr) notFound();
  // Órdenes de trabajo de esta PQR: solo en el panel y con Mantenimiento abierta (PQR ya lo está).
  const orders = isSectionOpen("mantenimiento") ? await listPqrOrders(db, session, pqr.id) : null;
  const canWrite = hasRole(session.role, WRITE_ROLES);
  const open = pqr.status !== "closed";

  return (
    <>
      <PageHeader
        title={pqrLabel(pqr.number)}
        description={`${PQR_TYPE_LABELS[pqr.type]} · Manzana ${pqr.blockNumber} · Lote ${pqr.lotNumber}`}
        actions={
          <Button asChild variant="outline">
            <Link href="/admin/pqr">
              <ArrowLeft /> Volver
            </Link>
          </Button>
        }
      />

      <div className="flex flex-col gap-4">
        <Card>
          <CardContent className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <PqrStatusBadge status={pqr.status} />
              {pqr.overdue ? <PqrOverdueBadge /> : null}
            </div>
            <h2 className="text-lg font-semibold break-words">{pqr.subject}</h2>
            <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
              <div>
                <dt className="inline text-muted-foreground">Residente: </dt>
                <dd className="inline break-words">{pqr.residentName}</dd>
              </div>
              <div>
                <dt className="inline text-muted-foreground">Creada: </dt>
                <dd className="inline">{formatDateTime(pqr.createdAt)}</dd>
              </div>
              <div>
                <dt className="inline text-muted-foreground">Fecha límite: </dt>
                <dd className="inline">{formatDay(pqr.dueOn)}</dd>
              </div>
              <div>
                <dt className="inline text-muted-foreground">Primera respuesta: </dt>
                <dd className="inline">{pqr.answeredAt ? formatDateTime(pqr.answeredAt) : "Sin responder"}</dd>
              </div>
            </dl>
            {pqr.residentLeft ? (
              <p role="note" className="flex items-start gap-2 rounded-xl bg-butter p-3 text-sm text-butter-ink" data-testid="pqr-resident-left">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                El residente ya no está en este lote o se dio de baja: ya no ve esta PQR en el portal.
              </p>
            ) : null}
            {canWrite && open ? (
              <div className="flex flex-wrap items-start gap-2">
                {pqr.status === "received" ? <StartPqrButton projectId={session.projectId} requestId={pqr.id} /> : null}
                {pqr.answeredAt ? <ClosePqrButton projectId={session.projectId} requestId={pqr.id} /> : null}
              </div>
            ) : null}
          </CardContent>
        </Card>

        {orders ? (
          <section aria-label="Órdenes de trabajo" className="flex flex-col gap-2" data-testid="pqr-maintenance">
            <h2 className="flex items-center gap-2 font-semibold">
              <Wrench className="size-4" aria-hidden /> Órdenes de trabajo
            </h2>
            <p className="text-xs text-muted-foreground">Solo las ve la administración; el residente no las ve.</p>
            {orders.length > 0 ? (
              <ul className="flex flex-col gap-1">
                {orders.map((o) => (
                  <li key={o.id} className="flex flex-wrap items-center gap-2 text-sm">
                    <Link href={`/admin/mantenimiento/${o.id}`} className="underline underline-offset-4">
                      {maintenanceLabel(o.number)}
                    </Link>
                    <span className="min-w-0 truncate">{o.title}</span>
                    <MaintenanceStatusBadge status={o.status} />
                  </li>
                ))}
              </ul>
            ) : null}
            {canWrite ? (
              <Button asChild variant="outline" className="self-start">
                <Link href={`/admin/mantenimiento/nueva?pqr=${pqr.id}`}>
                  <ClipboardPlus /> Crear orden de trabajo
                </Link>
              </Button>
            ) : null}
          </section>
        ) : null}

        {pqr.photos.length > 0 ? (
          <section aria-label="Fotos">
            <h2 className="mb-2 font-semibold">Fotos</h2>
            <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {pqr.photos.map((photo) => (
                <li key={photo.id}>
                  <a href={`/admin/pqr/${pqr.id}/fotos/${photo.id}`} target="_blank" rel="noopener">
                    {/* La foto sale por una ruta con sesión y sin caché; no por una URL pública. */}
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/admin/pqr/${pqr.id}/fotos/${photo.id}`}
                      alt={`Foto ${photo.position}`}
                      width={photo.width}
                      height={photo.height}
                      className="aspect-square w-full rounded-xl border object-cover"
                    />
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section aria-label="Conversación">
          <h2 className="mb-2 font-semibold">Conversación</h2>
          <ol className="flex flex-col gap-3">
            {pqr.messages.map((m) => (
              <MessageBubble
                key={m.id}
                testId={m.visibility === "internal" ? "pqr-note" : "pqr-message"}
                tone={m.author === "resident" ? "resident" : m.visibility === "internal" ? "internal" : "answer"}
                header={
                  <>
                    {m.visibility === "internal" ? (
                      <span className="flex items-center gap-1 font-semibold text-butter-ink">
                        <EyeOff className="size-3" aria-hidden /> Nota interna · el residente no la ve
                      </span>
                    ) : m.author === "staff" ? (
                      <span className="font-semibold text-primary">Respuesta al residente</span>
                    ) : (
                      <span className="font-semibold">Residente</span>
                    )}
                    <span>· {m.authorName}</span>
                    <span>· {formatDateTime(m.createdAt)}</span>
                  </>
                }
                body={m.body}
              />
            ))}
          </ol>
        </section>

        {canWrite && open ? <PqrComposer projectId={session.projectId} requestId={pqr.id} /> : null}
        {!open ? (
          <p className="text-sm text-muted-foreground" data-testid="pqr-closed">
            PQR cerrada: no admite mensajes.
          </p>
        ) : null}
      </div>
    </>
  );
}
