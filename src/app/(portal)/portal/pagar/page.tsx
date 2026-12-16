import { Building, Info, Landmark, ShieldCheck } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatCOP } from "@/lib/money";
import { demoResident } from "@/server/demo-data";
import { assertModuleEnabled } from "@/server/modules";
import { requireResidentSession } from "@/server/auth/resident-session";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Pagar" };

export default async function PortalPayPage() {
  const session = await requireResidentSession();
  assertModuleEnabled(session, "payments");

  const charges = demoResident.charges;
  const total = charges.reduce((sum, c) => sum + c.amount, 0);

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Pagar" description={demoResident.unit} />

      <Card>
        <CardHeader>
          <CardTitle>Resumen</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="divide-y">
            {charges.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-4 py-3">
                <div>
                  <p className="font-medium">{c.concept}</p>
                  <p className="text-xs text-muted-foreground">{c.period}</p>
                </div>
                <span className="font-semibold">{formatCOP(c.amount)}</span>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex items-center justify-between rounded-xl bg-lavender px-4 py-3">
            <span className="font-semibold text-lavender-ink">Total a pagar</span>
            <span className="font-serif text-2xl font-semibold">{formatCOP(total)}</span>
          </div>
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader>
          <CardTitle>Medio de pago</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <label className="flex cursor-pointer items-center gap-3 rounded-xl border-2 border-primary bg-secondary/50 p-4">
            <input type="radio" name="method" defaultChecked className="size-4 accent-[var(--primary)]" />
            <span className="grid size-10 place-items-center rounded-lg bg-sky text-sky-ink">
              <Landmark className="size-5" />
            </span>
            <span className="flex-1">
              <span className="block font-semibold">PSE</span>
              <span className="block text-xs text-muted-foreground">Débito desde tu cuenta bancaria</span>
            </span>
          </label>
          <div className="flex items-center gap-3 rounded-xl border border-dashed p-4 text-muted-foreground">
            <span className="grid size-10 place-items-center rounded-lg bg-muted">
              <Building className="size-5" />
            </span>
            <span className="text-sm">Más medios de pago próximamente</span>
          </div>
        </CardContent>
      </Card>

      <div className="mt-6 flex flex-col gap-3">
        <Button size="lg" disabled className="w-full">
          Continuar a PSE · {formatCOP(total)}
        </Button>
        <p className="flex items-start gap-2 text-xs text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0" />
          Vista de demostración: el pago se habilita cuando se conecte la pasarela.
        </p>
        <p className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
          <ShieldCheck className="size-3.5 text-mint-ink" /> Pago seguro. Recibirás el comprobante por WhatsApp.
        </p>
      </div>
    </div>
  );
}
