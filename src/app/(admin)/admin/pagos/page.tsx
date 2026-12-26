import { Ban, CalendarCheck, Coins, Download, Landmark, Percent, PiggyBank, Wallet } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { PaymentsTable } from "@/components/payments/payments-table";
import { Button } from "@/components/ui/button";
import { StatCard } from "@/components/ui/stat-card";
import { EXPORT_ROLES, hasRole } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatCOP } from "@/lib/money";
import { paymentFiltersToParams, resolvePaymentFilters } from "@/lib/validation/payment-filters";
import { requireProjectSession } from "@/server/auth/staff-session";
import { listBlocks } from "@/server/lots";
import { listPaymentRecords } from "@/server/payments/records";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Pagos" };

export default async function AdminPaymentsPage({ searchParams }: PageProps<"/admin/pagos">) {
  const session = await requireProjectSession();
  // Sin filtros en la URL: el mes en curso (Bogotá) hasta hoy, calculado en cada entrada.
  // Se redirige para que «Desde» y «Hasta» muestren el periodo consultado.
  const { filters, defaulted } = resolvePaymentFilters(await searchParams);
  if (defaulted) redirect(`/admin/pagos?${paymentFiltersToParams(filters)}`);
  const db = getDb();
  const [{ rows, total, page, totals }, blocks] = await Promise.all([
    listPaymentRecords(db, session, filters),
    listBlocks(db, session),
  ]);
  const exportParams = paymentFiltersToParams(filters);

  return (
    <>
      <PageHeader
        title="Pagos"
        description={`Pagos recibidos por PSE en ${session.projectName}. Filtra por fechas (hora de Bogotá), estado, manzana o lote.`}
        actions={
          <>
            <Button asChild variant="outline">
              <Link href="/admin/mora">
                <Percent /> Mora e IBC
              </Link>
            </Button>
            {hasRole(session.role, EXPORT_ROLES) ? (
              <Button asChild variant="outline">
                {/* Descarga: con <a> para que Next no la precargue. */}
                <a href={`/admin/pagos/exportar?${exportParams}`} download>
                  <Download /> Exportar a Excel
                </a>
              </Button>
            ) : null}
          </>
        }
      />
      <section
        aria-label="Totales del periodo"
        className={`mb-6 grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 ${totals.reservation > 0 ? "lg:grid-cols-6" : "lg:grid-cols-5"}`}
        data-testid="payment-totals"
      >
        <StatCard label="Recaudado" value={formatCOP(totals.collected)} hint="Pagos aplicados" icon={Wallet} tone="mint" />
        <StatCard label="Capital" value={formatCOP(totals.capital)} icon={Landmark} tone="sky" />
        <StatCard label="Intereses" value={formatCOP(totals.interest)} icon={Coins} tone="butter" />
        <StatCard label="Saldos a favor generados" value={formatCOP(totals.credit)} icon={PiggyBank} tone="lavender" />
        {/* Las reservas suman en lo recaudado, aparte de cuotas, mora y saldo a favor. */}
        {totals.reservation > 0 ? (
          <StatCard label="Reservas" value={formatCOP(totals.reservation)} hint="Pagos de zonas comunes" icon={CalendarCheck} tone="sky" />
        ) : null}
        <StatCard
          label="Anulaciones"
          value={formatCOP(totals.reversedAmount)}
          hint={`${totals.reversedCount} ${totals.reversedCount === 1 ? "pago anulado" : "pagos anulados"}`}
          icon={Ban}
          tone="rose"
        />
      </section>
      <PaymentsTable rows={rows} total={total} page={page} blocks={blocks} />
    </>
  );
}
