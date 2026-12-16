import Link from "next/link";
import {
  AlertCircle,
  ArrowRight,
  CircleCheck,
  Download,
  HandCoins,
  Receipt,
} from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { ModuleGrid } from "@/components/modules/module-grid";
import { PaymentStatusBadge } from "@/components/payments/payment-status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { StatCard } from "@/components/ui/stat-card";
import { formatDate, formatPeriod } from "@/lib/dates";
import { formatCOP, formatCOPCompact } from "@/lib/money";
import { demoDashboard, demoPayments } from "@/server/demo-data";
import { getSession } from "@/server/session";

export const metadata = { title: "Inicio" };

export default async function AdminHomePage() {
  const session = await getSession("admin");
  const d = demoDashboard;
  const percentCollected = Math.round((d.collectedThisMonth / d.expectedThisMonth) * 100);
  const percentUpToDate = Math.round((d.unitsUpToDate / d.totalUnits) * 100);
  const maxMonthly = Math.max(...d.monthly.map((m) => m.amount));
  const recent = demoPayments.slice(0, 6);

  return (
    <>
      <PageHeader
        title={
          <>
            Hola, {session.userName} <span className="inline-block origin-bottom-right">👋</span>
          </>
        }
        description={`Así va el recaudo de ${formatPeriod(new Date("2026-12-16T15:00:00Z")).toLowerCase()}.`}
        actions={
          <>
            <Button variant="outline" disabled title="Próximamente">
              <Download /> Exportar a Excel
            </Button>
            <Button asChild>
              <Link href="/admin/pagos">
                Ver pagos <ArrowRight />
              </Link>
            </Button>
          </>
        }
      />

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label="Recaudo del mes"
          value={formatCOPCompact(d.collectedThisMonth)}
          hint={`${percentCollected}% de lo esperado`}
          icon={HandCoins}
          tone="mint"
        />
        <StatCard
          label="Pagos hoy"
          value={String(d.paymentsToday)}
          hint="Por PSE"
          icon={Receipt}
          tone="lavender"
        />
        <StatCard
          label="Unidades al día"
          value={`${percentUpToDate}%`}
          hint={`${d.unitsUpToDate.toLocaleString("es-CO")} de ${d.totalUnits.toLocaleString("es-CO")}`}
          icon={CircleCheck}
          tone="sky"
        />
        <StatCard
          label="Cartera vencida"
          value={formatCOPCompact(d.overdueBalance)}
          hint="Saldo pendiente"
          icon={AlertCircle}
          tone="peach"
        />
      </section>

      <section className="mt-6 grid gap-6 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader>
            <CardTitle>Recaudo mensual</CardTitle>
            <CardDescription>Últimos seis meses</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex h-52 items-end gap-3 md:gap-5" role="img" aria-label="Gráfico de recaudo de los últimos seis meses">
              {d.monthly.map((m, i) => {
                const isCurrent = i === d.monthly.length - 1;
                return (
                  <div key={m.month} className="flex h-full flex-1 flex-col items-center justify-end gap-2">
                    <span className="text-[10px] font-semibold text-muted-foreground md:text-xs">
                      {formatCOPCompact(m.amount)}
                    </span>
                    <div
                      className={
                        isCurrent
                          ? "w-full rounded-t-xl rounded-b-md bg-primary"
                          : "w-full rounded-t-xl rounded-b-md bg-lavender"
                      }
                      style={{ height: `${Math.round((m.amount / maxMonthly) * 100)}%` }}
                    />
                    <span className="text-xs text-muted-foreground">{m.month}</span>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Meta del mes</CardTitle>
            <CardDescription>Recaudo frente a lo facturado</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col items-center">
            <ProgressRing percent={percentCollected} />
            <dl className="mt-5 grid w-full grid-cols-2 gap-3 text-sm">
              <div className="rounded-xl bg-muted p-3">
                <dt className="text-xs text-muted-foreground">Recaudado</dt>
                <dd className="font-semibold">{formatCOP(d.collectedThisMonth)}</dd>
              </div>
              <div className="rounded-xl bg-muted p-3">
                <dt className="text-xs text-muted-foreground">Facturado</dt>
                <dd className="font-semibold">{formatCOP(d.expectedThisMonth)}</dd>
              </div>
            </dl>
          </CardContent>
        </Card>
      </section>

      <section className="mt-6">
        <Card>
          <CardHeader>
            <CardTitle>Pagos recientes</CardTitle>
            <CardDescription>Los últimos pagos recibidos por PSE</CardDescription>
            <CardAction>
              <Button asChild variant="ghost" size="sm">
                <Link href="/admin/pagos">Ver todos</Link>
              </Button>
            </CardAction>
          </CardHeader>
          <CardContent>
            <ul className="divide-y">
              {recent.map((p) => (
                <li key={p.id} className="flex items-center gap-3 py-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-full bg-sky font-serif text-sm font-semibold text-sky-ink">
                    {p.resident.charAt(0)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{p.unit}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {p.resident} · {p.bank} · {formatDate(new Date(p.paidAt))}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <span className="text-sm font-semibold">{formatCOP(p.amount)}</span>
                    <PaymentStatusBadge status={p.status} />
                  </div>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </section>

      <section className="mt-8">
        <h2 className="mb-4 text-2xl font-medium">Módulos</h2>
        <ModuleGrid
          section="admin"
          modules={["payments", "portfolio", "reservations", "pqr", "announcements", "assemblies"]}
          enabled={session.enabledModules}
        />
      </section>
    </>
  );
}

function ProgressRing({ percent }: { percent: number }) {
  const radius = 54;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference * (1 - Math.min(percent, 100) / 100);
  return (
    <div className="relative size-40">
      <svg viewBox="0 0 128 128" className="size-full -rotate-90">
        <circle cx="64" cy="64" r={radius} fill="none" stroke="var(--lavender)" strokeWidth="12" />
        <circle
          cx="64"
          cy="64"
          r={radius}
          fill="none"
          stroke="var(--primary)"
          strokeWidth="12"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
        />
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center">
        <div>
          <p className="font-serif text-4xl font-semibold">{percent}%</p>
          <p className="text-xs text-muted-foreground">recaudado</p>
        </div>
      </div>
    </div>
  );
}
