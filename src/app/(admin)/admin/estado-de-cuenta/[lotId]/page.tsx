import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { DownloadStatementButton, StatementFilter, StatementView } from "@/components/account-statement/statement-view";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { EXPORT_ROLES, hasRole } from "@/config/roles";
import { getDb } from "@/db/client";
import { todayInBogota } from "@/lib/dates";
import { parseStatementPeriod } from "@/lib/validation/account-statement";
import { getStaffAccountStatement } from "@/server/account-statement";
import { requireProjectSession } from "@/server/auth/staff-session";
import { requireSection } from "@/server/sections";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Estado de cuenta" };

export default async function LotStatementPage({ params, searchParams }: PageProps<"/admin/estado-de-cuenta/[lotId]">) {
  requireSection("admin", "estado-de-cuenta");
  const session = await requireProjectSession();
  const { lotId } = await params;
  const today = todayInBogota();
  const period = parseStatementPeriod(await searchParams, today);
  const result = await getStaffAccountStatement(getDb(), session, lotId, period, today);
  if (!result) notFound();
  const base = `/admin/estado-de-cuenta/${lotId}`;
  const canDownload = hasRole(session.role, EXPORT_ROLES);

  return (
    <>
      <PageHeader
        title="Estado de cuenta"
        description={result.ok ? `Manzana ${result.statement.lot.blockNumber} · Lote ${result.statement.lot.lotNumber}` : undefined}
        actions={
          <Button asChild variant="outline">
            <Link href="/admin/estado-de-cuenta">
              <ArrowLeft /> Volver
            </Link>
          </Button>
        }
      />
      {result.ok ? (
        <>
          <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <StatementFilter action={base} period={period} />
            {canDownload ? <DownloadStatementButton href={`${base}/descargar`} period={period} /> : null}
          </div>
          <StatementView statement={result.statement} />
        </>
      ) : (
        <div
          role="alert"
          data-testid="missing-parameter"
          className="flex flex-col items-start gap-3 rounded-2xl border border-destructive/40 bg-card p-5 sm:flex-row sm:items-center sm:justify-between"
        >
          <div>
            <p className="font-semibold">No se puede generar el estado de cuenta de este lote.</p>
            <p className="text-sm text-muted-foreground">{result.missingParameter}</p>
          </div>
          <Button asChild>
            <Link href="/admin/mora">Registrar en Mora</Link>
          </Button>
        </div>
      )}
    </>
  );
}
