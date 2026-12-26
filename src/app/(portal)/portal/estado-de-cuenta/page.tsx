import { DownloadStatementButton, StatementFilter, StatementView } from "@/components/account-statement/statement-view";
import { PageHeader } from "@/components/layout/page-header";
import { getDb } from "@/db/client";
import { todayInBogota } from "@/lib/dates";
import { parseStatementPeriod } from "@/lib/validation/account-statement";
import { getResidentAccountStatement } from "@/server/account-statement";
import { requireResidentSession } from "@/server/auth/resident-session";
import { requireSection } from "@/server/sections";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Estado de cuenta" };

export default async function PortalStatementPage({ searchParams }: PageProps<"/portal/estado-de-cuenta">) {
  requireSection("portal", "estado-de-cuenta");
  const session = await requireResidentSession();
  const today = todayInBogota();
  const period = parseStatementPeriod(await searchParams, today);
  // Proyecto y lote salen de la sesión: la URL solo trae el periodo.
  const result = await getResidentAccountStatement(getDb(), session, period, today);

  return (
    <>
      <PageHeader title="Estado de cuenta" description={session.lotLabel} />
      {result.ok ? (
        <>
          <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
            <StatementFilter action="/portal/estado-de-cuenta" period={period} />
            <DownloadStatementButton href="/portal/estado-de-cuenta/descargar" period={period} />
          </div>
          <StatementView statement={result.statement} />
        </>
      ) : (
        <p role="alert" className="rounded-2xl border bg-card p-5 text-sm" data-testid="statement-unavailable">
          {result.message}
        </p>
      )}
    </>
  );
}
