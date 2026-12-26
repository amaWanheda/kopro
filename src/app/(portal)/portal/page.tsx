import Link from "next/link";
import { ArrowRight, CalendarClock, Megaphone, Package } from "lucide-react";

import { PaymentHistory } from "@/components/payments/payment-history";
import { SectionGrid } from "@/components/sections/section-grid";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PORTAL_SECTIONS } from "@/config/sections";
import { getDb } from "@/db/client";
import { formatDay } from "@/lib/dates";
import { feeLabel } from "@/lib/fee-label";
import { formatCOP } from "@/lib/money";
import { requireResidentSession } from "@/server/auth/resident-session";
import { countUnreadCirculars } from "@/server/circulars";
import { UserError } from "@/server/errors";
import { countResidentPendingPackages } from "@/server/gate";
import { getResidentBalance, type ResidentBalance } from "@/server/payments/lot-fees";
import { listLotPaymentHistory } from "@/server/payments/records";
import { isSectionOpen, localPreviewSlugs } from "@/server/sections";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Inicio" };

export default async function PortalHomePage() {
  const session = await requireResidentSession();
  let balance: ResidentBalance | null = null;
  let balanceError: string | null = null;
  const history = (await listLotPaymentHistory(getDb(), session)).slice(0, 4);
  try {
    balance = await getResidentBalance(getDb(), session);
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    balanceError = error.message;
  }
  // Circulares sin leer: solo con la sección abierta (sin leer datos si está cerrada).
  const unreadCirculars = isSectionOpen("circulares") ? await countUnreadCirculars(getDb(), session) : null;
  // Paquetes por entregar: igual, solo con «Visitas y paquetes» abierta.
  const pendingPackages = isSectionOpen("porteria") ? await countResidentPendingPackages(getDb(), session) : null;

  return (
    <div className="grid gap-6 lg:grid-cols-5">
      <div className="flex min-w-0 flex-col gap-6 lg:col-span-3">
        <div>
          <p className="text-muted-foreground">Hola, {session.userName} 👋</p>
          <h1 className="text-3xl md:text-4xl">{session.lotLabel}</h1>
        </div>

        <section className="@container relative overflow-hidden rounded-[1.75rem] bg-gradient-to-br from-lavender via-sky to-mint p-6 md:p-8">
          <div aria-hidden="true" className="absolute -top-10 -right-10 size-40 rounded-full bg-white/40 blur-2xl" />
          <p className="relative text-sm font-semibold text-lavender-ink">Saldo a pagar</p>
          {balance ? (
            <>
              {/* El saldo se ajusta al ancho de la tarjeta para que un importe largo no se corte. */}
              <p
                className="relative mt-1 text-[clamp(1.75rem,12.5cqi,3rem)] font-semibold tracking-tight whitespace-nowrap md:text-6xl"
                data-testid="home-balance"
              >
                {formatCOP(balance.total)}
              </p>
              <p className="relative mt-2 text-sm text-foreground/70">
                Capital {formatCOP(balance.capital)} · Intereses de mora {formatCOP(balance.interest)}
              </p>
              {balance.fees.length === 0 ? (
                <p className="relative mt-1 text-sm font-semibold" data-testid="home-up-to-date">
                  Estás al día.
                  {balance.advance
                    ? ` Puedes pagar por adelantado la ${feeLabel(balance.advance).toLowerCase()}.`
                    : null}
                </p>
              ) : (
                <ul className="relative mt-4 grid gap-3 sm:grid-cols-2" aria-label="Cuotas pendientes">
                  {balance.fees.map((fee) => (
                    <li key={fee.feeId} className="rounded-2xl bg-white/60 p-4" data-testid="home-fee">
                      <p className="text-sm font-semibold">{feeLabel(fee)}</p>
                      {fee.note ? (
                        <p className="mt-1 text-sm break-words whitespace-pre-line text-foreground/70" data-testid="home-fee-note">
                          Nota: {fee.note}
                        </p>
                      ) : null}
                      <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 text-sm [&_dd]:whitespace-nowrap [&_dd]:tabular-nums">
                        <dt className="text-foreground/70">Capital</dt>
                        <dd className="text-right">{formatCOP(fee.capital)}</dd>
                        <dt className="text-foreground/70">Mora al día de hoy</dt>
                        <dd className="text-right">{formatCOP(fee.interest)}</dd>
                        <dt className="font-semibold">Total</dt>
                        <dd className="text-right font-semibold">{formatCOP(fee.capital + fee.interest)}</dd>
                      </dl>
                    </li>
                  ))}
                </ul>
              )}
              {balance.credit > 0 ? (
                <p className="relative mt-1 text-sm font-semibold text-mint-ink" data-testid="home-credit">
                  Saldo a favor: {formatCOP(balance.credit)}
                </p>
              ) : null}
              <p className="relative mt-1 flex items-center gap-1.5 text-sm text-foreground/70">
                <CalendarClock className="size-4" />
                Calculado al {formatDay(balance.asOf)}
              </p>
            </>
          ) : (
            <p className="relative mt-2 text-sm text-foreground/80">{balanceError}</p>
          )}
          <div className="relative mt-6 flex flex-col gap-2 sm:flex-row">
            {balance && (balance.total > 0 || balance.advance) ? (
              <Button asChild size="lg">
                <Link href="/portal/pagar">
                  {balance.total > 0 ? "Pagar" : "Pagar por adelantado"} <ArrowRight />
                </Link>
              </Button>
            ) : null}
            <Button asChild size="lg" variant="outline" className="border-white/70 bg-white/50 hover:bg-white/80">
              <Link href="/portal/pagos">Ver mis pagos</Link>
            </Button>
          </div>
        </section>

        {unreadCirculars !== null ? (
          <Link
            href="/portal/circulares"
            className="flex items-center gap-3 rounded-2xl border bg-card p-4 underline-offset-4 hover:underline"
            data-testid="home-circulars"
          >
            <Megaphone className="size-5 shrink-0 text-primary" aria-hidden />
            <span className="min-w-0 text-sm">
              <span className="block font-semibold">Circulares</span>
              {unreadCirculars === 0
                ? "No tienes circulares sin leer."
                : unreadCirculars === 1
                  ? "Tienes 1 circular sin leer."
                  : `Tienes ${unreadCirculars} circulares sin leer.`}
            </span>
            <ArrowRight className="ml-auto size-4 shrink-0" aria-hidden />
          </Link>
        ) : null}

        {pendingPackages !== null ? (
          <Link
            href="/portal/porteria"
            className="flex items-center gap-3 rounded-2xl border bg-card p-4 underline-offset-4 hover:underline"
            data-testid="home-packages"
          >
            <Package className="size-5 shrink-0 text-primary" aria-hidden />
            <span className="min-w-0 text-sm">
              <span className="block font-semibold">Paquetes</span>
              {pendingPackages === 0
                ? "No tienes paquetes por entregar."
                : pendingPackages === 1
                  ? "Tienes 1 paquete por entregar en la portería."
                  : `Tienes ${pendingPackages} paquetes por entregar en la portería.`}
            </span>
            <ArrowRight className="ml-auto size-4 shrink-0" aria-hidden />
          </Link>
        ) : null}

        <section>
          <h2 className="mb-3 text-xl">Servicios</h2>
          <SectionGrid
            area="portal"
            sections={PORTAL_SECTIONS.filter((s) => s.slug !== "inicio" && s.slug !== "pagar")}
            localPreview={localPreviewSlugs("portal")}
          />
        </section>
      </div>

      <Card className="min-w-0 self-start lg:col-span-2">
        <CardHeader>
          <CardTitle>Últimos pagos</CardTitle>
          <CardAction>
            <Button asChild variant="ghost" size="sm">
              <Link href="/portal/pagos">Ver todos</Link>
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          <PaymentHistory rows={history} compact />
        </CardContent>
      </Card>
    </div>
  );
}
