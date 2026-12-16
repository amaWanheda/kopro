import Link from "next/link";
import { ArrowRight, CalendarClock, ReceiptText } from "lucide-react";

import { ModuleGrid } from "@/components/modules/module-grid";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDate } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import { demoResident } from "@/server/demo-data";
import { requireResidentSession } from "@/server/auth/resident-session";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Inicio" };

export default async function PortalHomePage() {
  const session = await requireResidentSession();
  const r = demoResident;
  const balance = r.charges.reduce((sum, c) => sum + c.amount, 0);

  return (
    <div className="grid gap-6 lg:grid-cols-5">
      <div className="flex min-w-0 flex-col gap-6 lg:col-span-3">
        <div>
          <p className="text-muted-foreground">Hola, {session.userName} 👋</p>
          <h1 className="text-3xl font-medium md:text-4xl">{session.unitLabel}</h1>
        </div>

        <section className="relative overflow-hidden rounded-[1.75rem] bg-gradient-to-br from-lavender via-sky to-mint p-6 md:p-8">
          <div aria-hidden="true" className="absolute -top-10 -right-10 size-40 rounded-full bg-white/40 blur-2xl" />
          <p className="relative text-sm font-semibold text-lavender-ink">Saldo a pagar</p>
          <p className="relative mt-1 font-serif text-5xl font-semibold tracking-tight md:text-6xl">
            {formatCOP(balance)}
          </p>
          <p className="relative mt-2 flex items-center gap-1.5 text-sm text-foreground/70">
            <CalendarClock className="size-4" />
            Vence el {formatDate(new Date(r.dueDate))}
          </p>
          <div className="relative mt-6 flex flex-col gap-2 sm:flex-row">
            <Button asChild size="lg">
              <Link href="/portal/pagar">
                Pagar con PSE <ArrowRight />
              </Link>
            </Button>
            <Button asChild size="lg" variant="outline" className="border-white/70 bg-white/50 hover:bg-white/80">
              <Link href="/portal/pagos">Ver mis pagos</Link>
            </Button>
          </div>
        </section>

        <section>
          <h2 className="mb-3 text-xl font-medium">Servicios</h2>
          <ModuleGrid
            section="portal"
            modules={["payments", "portfolio", "reservations", "pqr", "announcements"]}
            enabled={session.enabledModules}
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
          <ul className="flex flex-col gap-2">
            {r.history.map((h) => (
              <li key={h.id} className="flex items-center gap-3 rounded-xl bg-muted/70 p-3">
                <span className="grid size-9 place-items-center rounded-full bg-mint text-mint-ink">
                  <ReceiptText className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{h.concept}</p>
                  <p className="text-xs text-muted-foreground">{formatDate(new Date(h.paidAt))}</p>
                </div>
                <span className="text-sm font-semibold">{formatCOP(h.amount)}</span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
