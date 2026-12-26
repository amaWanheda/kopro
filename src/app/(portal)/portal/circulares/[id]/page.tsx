import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { CircularBody } from "@/components/circulars/circular-ui";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { circularLabel } from "@/config/circulars";
import { getDb } from "@/db/client";
import { formatDate } from "@/lib/dates";
import { requireResidentSession } from "@/server/auth/resident-session";
import { getResidentCircular } from "@/server/circulars";
import { requireSection } from "@/server/sections";

import { MarkCircularRead } from "../mark-read";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Circular" };

export default async function PortalCircularDetailPage({ params }: PageProps<"/portal/circulares/[id]">) {
  requireSection("portal", "circulares");
  const session = await requireResidentSession();
  const { id } = await params;
  // Solo una publicada para todo el proyecto o la manzana del lote de la sesión. Generar la página no registra la lectura.
  const circular = await getResidentCircular(getDb(), session, id);
  if (!circular) notFound();

  return (
    <>
      <PageHeader
        title={circularLabel(circular.number)}
        actions={
          <Button asChild variant="outline">
            <Link href="/portal/circulares">
              <ArrowLeft /> Circulares
            </Link>
          </Button>
        }
      />
      <CircularBody
        label={circularLabel(circular.number)}
        title={circular.title}
        body={circular.body}
        important={circular.important}
        dateText={formatDate(circular.publishedAt)}
        attachment={circular.attachment ? { ...circular.attachment, href: `/portal/circulares/${circular.id}/adjunto` } : null}
      />
      <MarkCircularRead circularId={circular.id} />
    </>
  );
}
