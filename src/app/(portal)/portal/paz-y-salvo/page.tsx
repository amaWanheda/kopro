import Link from "next/link";
import { CheckCircle2 } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { BlockersList } from "@/components/peace-certificates/blockers-list";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { getDb } from "@/db/client";
import { formatDay, todayInBogota } from "@/lib/dates";
import { requireResidentSession } from "@/server/auth/resident-session";
import { getResidentPeaceStatus } from "@/server/peace-certificates";
import { requireSection } from "@/server/sections";

import { DownloadCertificateButton } from "./download-button";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Paz y salvo" };

export default async function PortalPeacePage() {
  requireSection("portal", "paz-y-salvo");
  const session = await requireResidentSession();
  // Proyecto, lote y residente salen de la sesión.
  const status = await getResidentPeaceStatus(getDb(), session, todayInBogota());

  return (
    <>
      <PageHeader title="Paz y salvo" description={session.lotLabel} />
      <Card>
        <CardContent className="flex flex-col gap-4">
          {status.kind === "eligible" ? (
            <>
              <p className="flex items-start gap-2" data-testid="peace-eligible">
                <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
                <span>
                  Estás al día. Tu paz y salvo es válido hasta el <strong>{formatDay(status.validUntil)}</strong>.
                </span>
              </p>
              <DownloadCertificateButton />
            </>
          ) : status.kind === "debt" ? (
            <>
              <p role="alert">Para descargar tu paz y salvo, primero paga estas cuotas vencidas:</p>
              <BlockersList blockers={status.blockers} />
              <Button asChild className="self-start">
                <Link href="/portal/pagar">Pagar</Link>
              </Button>
            </>
          ) : (
            <p role="alert" className="text-sm" data-testid="peace-unavailable">
              {status.message}
            </p>
          )}
        </CardContent>
      </Card>
    </>
  );
}
