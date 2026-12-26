import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, CheckCircle2 } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { BlockersList } from "@/components/peace-certificates/blockers-list";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EXPORT_ROLES, hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatDay, todayInBogota } from "@/lib/dates";
import { requireProjectSession } from "@/server/auth/staff-session";
import { canIssue, getStaffPeaceCheck } from "@/server/peace-certificates";
import { requireSection } from "@/server/sections";

import { IssueCertificateButton } from "../peace-forms";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Paz y salvo" };

export default async function LotPeacePage({ params }: PageProps<"/admin/paz-y-salvo/[lotId]">) {
  requireSection("admin", "paz-y-salvo");
  const session = await requireProjectSession();
  const { lotId } = await params;
  const today = todayInBogota();
  const check = await getStaffPeaceCheck(getDb(), session, lotId, today);
  if (!check) notFound();
  const { lot, resident, debt, signer } = check;
  const canWrite = hasRole(session.role, WRITE_ROLES);

  return (
    <>
      <PageHeader
        title="Paz y salvo"
        description={`Manzana ${lot.blockNumber} · Lote ${lot.lotNumber}`}
        actions={
          <Button asChild variant="outline">
            <Link href="/admin/paz-y-salvo">
              <ArrowLeft /> Volver
            </Link>
          </Button>
        }
      />

      <div className="flex flex-col gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Residente</CardTitle>
          </CardHeader>
          <CardContent>
            {resident ? (
              <p className="break-words">{resident.name}</p>
            ) : (
              <p role="alert" className="text-sm text-destructive" data-testid="peace-no-resident">
                El lote no tiene residente: el paz y salvo se emite a nombre del residente del lote.
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Saldo a hoy</CardTitle>
          </CardHeader>
          <CardContent>
            {!debt.ok ? (
              <div
                role="alert"
                data-testid="missing-parameter"
                className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="font-semibold">No se puede calcular el saldo del lote.</p>
                  <p className="text-sm text-muted-foreground">{debt.missingParameter}</p>
                </div>
                <Button asChild>
                  <Link href="/admin/mora">Registrar en Mora</Link>
                </Button>
              </div>
            ) : debt.blockers.length > 0 ? (
              <div className="flex flex-col gap-2">
                <p role="alert" className="text-sm">
                  No se puede emitir: estas cuotas vencieron y tienen saldo pendiente. Un saldo a favor no las compensa hasta que se aplique.
                </p>
                <BlockersList blockers={debt.blockers} />
              </div>
            ) : (
              <p className="flex items-center gap-2 text-sm" data-testid="peace-clear">
                <CheckCircle2 className="size-4 shrink-0 text-primary" aria-hidden /> No debe nada con vencimiento hasta hoy.
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Emisión</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {signer ? (
              <p className="text-sm text-muted-foreground">
                Firma: <span className="text-foreground">{signer.name}</span>, {signer.title}. Válido hasta el {formatDay(check.validUntil)}.
              </p>
            ) : (
              <div role="alert" className="flex flex-col items-start gap-2 text-sm">
                <p>Falta configurar el firmante (nombre, cargo e imagen de la firma).</p>
                <Button asChild variant="outline" size="sm">
                  <Link href="/admin/paz-y-salvo">Configurar firmante</Link>
                </Button>
              </div>
            )}
            {canWrite && canIssue(check) ? (
              <IssueCertificateButton projectId={session.projectId} lotId={lot.id} canDownload={hasRole(session.role, EXPORT_ROLES)} />
            ) : null}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
