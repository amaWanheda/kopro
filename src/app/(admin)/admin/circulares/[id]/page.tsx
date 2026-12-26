import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, CheckCircle2, Circle } from "lucide-react";

import { CircularBody, CircularStatusBadge, ImportantBadge } from "@/components/circulars/circular-ui";
import { PageHeader } from "@/components/layout/page-header";
import { PlainText } from "@/components/pqr/pqr-ui";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { audienceLabel, circularLabel } from "@/config/circulars";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatDate, formatDateTime } from "@/lib/dates";
import { requireProjectSession } from "@/server/auth/staff-session";
import { getStaffCircular, listProjectBlocks } from "@/server/circulars";
import { requireSection } from "@/server/sections";

import { CircularEditor, CircularPdfUploader, DeleteCircularButton, PublishCircularButton, WithdrawCircularButton } from "../circular-forms";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Circulares" };

export default async function AdminCircularDetailPage({ params }: PageProps<"/admin/circulares/[id]">) {
  requireSection("admin", "circulares");
  const session = await requireProjectSession();
  const { id } = await params;
  const db = getDb();
  const circular = await getStaffCircular(db, session, id);
  if (!circular) notFound();
  const canWrite = hasRole(session.role, WRITE_ROLES);
  const isDraft = circular.status === "draft";
  const blocks = isDraft && canWrite ? await listProjectBlocks(db, session) : [];
  const pdfHref = `/admin/circulares/${circular.id}/adjunto`;
  const readCount = circular.lotReads?.filter((l) => l.readAt !== null).length ?? 0;

  return (
    <>
      <PageHeader
        title={circular.number === null ? "Borrador de circular" : circularLabel(circular.number)}
        description={audienceLabel(circular.audience, circular.blocks)}
        actions={
          <Button asChild variant="outline">
            <Link href="/admin/circulares">
              <ArrowLeft /> Volver
            </Link>
          </Button>
        }
      />

      <div className="flex flex-col gap-4">
        <Card>
          <CardContent className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <CircularStatusBadge status={circular.status} />
              {circular.important ? <ImportantBadge /> : null}
            </div>
            <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
              <div>
                <dt className="inline text-muted-foreground">Creada: </dt>
                <dd className="inline">{formatDateTime(circular.createdAt)}</dd>
              </div>
              {circular.publishedAt ? (
                <div>
                  <dt className="inline text-muted-foreground">Publicada: </dt>
                  <dd className="inline">{formatDateTime(circular.publishedAt)}</dd>
                </div>
              ) : null}
              {circular.withdrawnAt ? (
                <div>
                  <dt className="inline text-muted-foreground">Retirada: </dt>
                  <dd className="inline">{formatDateTime(circular.withdrawnAt)}</dd>
                </div>
              ) : null}
              <div>
                <dt className="inline text-muted-foreground">Lotes con residente a los que llega: </dt>
                <dd className="inline">{circular.recipients.toLocaleString("es-CO")}</dd>
              </div>
            </dl>
            {circular.withdrawalReason ? (
              <div className="rounded-xl bg-muted p-3" data-testid="circular-withdrawal-reason">
                <p className="text-xs font-semibold text-muted-foreground">Motivo del retiro (no lo ven los residentes)</p>
                <PlainText>{circular.withdrawalReason}</PlainText>
              </div>
            ) : null}
            {canWrite ? (
              <div className="flex flex-wrap items-start gap-2">
                {isDraft ? (
                  <>
                    <PublishCircularButton projectId={session.projectId} circularId={circular.id} recipients={circular.recipients} />
                    <DeleteCircularButton projectId={session.projectId} circularId={circular.id} />
                  </>
                ) : null}
                {circular.status === "published" ? <WithdrawCircularButton projectId={session.projectId} circularId={circular.id} /> : null}
              </div>
            ) : null}
          </CardContent>
        </Card>

        {isDraft && canWrite ? (
          <Card>
            <CardHeader>
              <CardTitle>Editar borrador</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-6">
              <CircularEditor
                projectId={session.projectId}
                blocks={blocks}
                initial={{
                  id: circular.id,
                  title: circular.title,
                  body: circular.body,
                  audience: circular.audience,
                  blocks: circular.blocks,
                  important: circular.important,
                }}
              />
              <div className="flex flex-col gap-2 border-t pt-4">
                <h3 className="text-sm font-semibold">PDF adjunto</h3>
                <CircularPdfUploader projectId={session.projectId} circularId={circular.id} hasPdf={circular.attachment !== null} />
              </div>
            </CardContent>
          </Card>
        ) : null}

        <section aria-label={isDraft ? "Vista previa en el portal" : "Circular"}>
          <h2 className="mb-2 font-semibold">{isDraft ? "Así se verá en el portal" : "Circular"}</h2>
          <CircularBody
            label={circular.number === null ? "Circular (el número se asigna al publicar)" : circularLabel(circular.number)}
            title={circular.title}
            body={circular.body}
            important={circular.important}
            dateText={circular.publishedAt ? formatDate(circular.publishedAt) : "Fecha de publicación"}
            attachment={circular.attachment ? { ...circular.attachment, href: pdfHref } : null}
          />
        </section>

        {circular.lotReads ? (
          <Card>
            <CardHeader>
              <CardTitle data-testid="circular-read-summary">
                Leída en {readCount.toLocaleString("es-CO")} de {circular.lotReads.length.toLocaleString("es-CO")}{" "}
                {circular.lotReads.length === 1 ? "lote" : "lotes"}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="mb-3 text-xs text-muted-foreground">
                Lotes con residente a los que llega hoy. Un lote cuenta como leído si la abrió alguno de sus residentes actuales.
              </p>
              {circular.lotReads.length === 0 ? (
                <p className="text-sm text-muted-foreground">Ningún lote con residente.</p>
              ) : (
                <ul className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3" aria-label="Lectura por lote">
                  {circular.lotReads.map((l) => (
                    <li key={l.lotId} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm" data-testid="circular-lot-read">
                      {l.readAt ? (
                        <CheckCircle2 className="size-4 shrink-0 text-primary" aria-hidden />
                      ) : (
                        <Circle className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      )}
                      <span className="min-w-0">
                        Manzana {l.blockNumber} · Lote {l.lotNumber}
                        <span className="block text-xs text-muted-foreground">{l.readAt ? `Leída el ${formatDateTime(l.readAt)}` : "Sin leer"}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        ) : null}
      </div>
    </>
  );
}
