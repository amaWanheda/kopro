import { PageHeader } from "@/components/layout/page-header";
import { PaymentHistory } from "@/components/payments/payment-history";
import { Card, CardContent } from "@/components/ui/card";
import { getDb } from "@/db/client";
import { requireResidentSession } from "@/server/auth/resident-session";
import { listLotPaymentHistory } from "@/server/payments/records";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Mis pagos" };

export default async function PortalPaymentsPage() {
  const session = await requireResidentSession();
  const history = await listLotPaymentHistory(getDb(), session);

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Mis pagos" description="Historial y comprobantes de los pagos de tu lote." />
      <Card className="py-2">
        <CardContent className="px-2 md:px-3">
          <PaymentHistory rows={history} />
        </CardContent>
      </Card>
    </div>
  );
}
