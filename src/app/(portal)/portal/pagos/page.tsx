import { Download, ReceiptText } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { formatDate } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import { demoResident } from "@/server/demo-data";
import { assertModuleEnabled } from "@/server/modules";
import { requireResidentSession } from "@/server/auth/resident-session";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Mis pagos" };

export default async function PortalPaymentsPage() {
  const session = await requireResidentSession();
  assertModuleEnabled(session, "payments");

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Mis pagos" description="Historial y comprobantes de tus pagos." />
      <Card className="py-2">
        <CardContent className="px-2 md:px-3">
          <ul className="divide-y">
            {demoResident.history.map((h) => (
              <li key={h.id} className="flex items-center gap-3 px-2 py-4">
                <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-mint text-mint-ink">
                  <ReceiptText className="size-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{h.concept}</p>
                  <p className="text-xs text-muted-foreground">
                    {formatDate(new Date(h.paidAt))} · Ref. {h.reference}
                  </p>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <span className="font-semibold">{formatCOP(h.amount)}</span>
                  <Badge variant="mint">Aprobado</Badge>
                </div>
                <Button variant="ghost" size="icon" disabled aria-label="Descargar comprobante (próximamente)">
                  <Download />
                </Button>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
