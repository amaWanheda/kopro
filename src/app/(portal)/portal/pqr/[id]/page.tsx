import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, CheckCircle2 } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { MessageBubble, PqrStatusBadge } from "@/components/pqr/pqr-ui";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { PQR_PORTAL_NOTICE, PQR_STAFF_AUTHOR, PQR_TYPE_LABELS, pqrLabel } from "@/config/pqr";
import { getDb } from "@/db/client";
import { formatDateTime, formatDay } from "@/lib/dates";
import { requireResidentSession } from "@/server/auth/resident-session";
import { getResidentPqr } from "@/server/pqr";
import { requireSection } from "@/server/sections";

import { ReplyPqrForm } from "../pqr-forms";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "PQR" };

export default async function PortalPqrDetailPage({ params, searchParams }: PageProps<"/portal/pqr/[id]">) {
  requireSection("portal", "pqr");
  const session = await requireResidentSession();
  const { id } = await params;
  const { enviada } = await searchParams;
  // Solo una PQR del residente y el lote de la sesión, sin notas internas (filtradas en el servidor).
  const pqr = await getResidentPqr(getDb(), session, id);
  if (!pqr) notFound();

  return (
    <>
      <PageHeader
        title={pqrLabel(pqr.number)}
        description={PQR_TYPE_LABELS[pqr.type]}
        actions={
          <Button asChild variant="outline">
            <Link href="/portal/pqr">
              <ArrowLeft /> Mis PQR
            </Link>
          </Button>
        }
      />
      <div className="flex flex-col gap-4">
        {enviada === "1" ? (
          <p role="status" className="flex items-start gap-2 rounded-xl bg-mint p-3 text-sm text-mint-ink" data-testid="pqr-sent">
            <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden /> Recibimos tu PQR. {PQR_PORTAL_NOTICE}
          </p>
        ) : null}
        <Card>
          <CardContent className="flex flex-col gap-2">
            <div>
              <PqrStatusBadge status={pqr.status} />
            </div>
            <h2 className="text-lg font-semibold break-words">{pqr.subject}</h2>
            <p className="text-sm">
              Fecha límite de respuesta: <strong>{formatDay(pqr.dueOn)}</strong>
            </p>
            <p className="text-xs text-muted-foreground">Enviada el {formatDateTime(pqr.createdAt)}</p>
          </CardContent>
        </Card>

        {pqr.photos.length > 0 ? (
          <section aria-label="Fotos">
            <ul className="grid grid-cols-3 gap-2">
              {pqr.photos.map((photo) => (
                <li key={photo.id}>
                  <a href={`/portal/pqr/${pqr.id}/fotos/${photo.id}`} target="_blank" rel="noopener">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/portal/pqr/${pqr.id}/fotos/${photo.id}`}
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
          <ol className="flex flex-col gap-3">
            {pqr.messages.map((m) => (
              <MessageBubble
                key={m.id}
                testId="portal-pqr-message"
                tone={m.author === "staff" ? "answer" : "resident"}
                header={
                  <>
                    <span className="font-semibold">{m.author === "staff" ? PQR_STAFF_AUTHOR : "Tú"}</span>
                    <span>· {formatDateTime(m.createdAt)}</span>
                  </>
                }
                body={m.body}
              />
            ))}
          </ol>
        </section>

        {pqr.status === "closed" ? (
          <p className="text-sm text-muted-foreground">Esta PQR está cerrada. Si necesitas algo más, crea una nueva.</p>
        ) : (
          <Card>
            <CardContent>
              <ReplyPqrForm requestId={pqr.id} />
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}
