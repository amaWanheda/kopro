import { AlertTriangle, PartyPopper } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { getDb } from "@/db/client";
import { formatDay } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import { requireResidentSession } from "@/server/auth/resident-session";
import { UserError } from "@/server/errors";
import { getResidentBalance, type ResidentBalance } from "@/server/payments/lot-fees";

import { BalanceList } from "./balance-list";
import { AdvancePayForm, PayForm } from "./pay-form";

// La sesión se lee en cada petición (cookies) y la mora cambia cada día.
export const instant = false;

export const metadata = { title: "Pagar" };

export default async function PortalPayPage() {
  const session = await requireResidentSession();

  let balance: ResidentBalance;
  try {
    balance = await getResidentBalance(getDb(), session);
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    return (
      <div className="mx-auto max-w-2xl">
        <PageHeader title="Pagar" description={session.lotLabel} />
        <Card>
          <CardContent className="flex items-start gap-3 py-6">
            <AlertTriangle className="mt-0.5 size-5 shrink-0 text-butter-ink" />
            <p className="text-sm">{error.message}</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Pagar" description={`${session.lotLabel} · saldo al ${formatDay(balance.asOf)}`} />
      {balance.fees.length === 0 ? (
        <>
          <Card>
            <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
              <span className="grid size-14 place-items-center rounded-2xl bg-mint text-mint-ink">
                <PartyPopper className="size-7" />
              </span>
              <p className="text-lg font-semibold">Estás al día</p>
              <p className="text-sm text-muted-foreground">No tienes cuotas pendientes por pagar.</p>
              {balance.credit > 0 ? (
                <p className="rounded-xl bg-mint px-4 py-2 text-sm text-mint-ink" data-testid="credit">
                  Tienes un saldo a favor de <strong>{formatCOP(balance.credit)}</strong>. La administración decidirá si lo aplica a tu próxima cuota o te lo devuelve.
                </p>
              ) : null}
            </CardContent>
          </Card>
          {balance.advance ? <AdvancePayForm fee={balance.advance} /> : null}
        </>
      ) : (
        <>
          {balance.credit > 0 ? (
            <p className="mb-4 rounded-xl bg-mint px-4 py-3 text-sm text-mint-ink" data-testid="credit">
              Tienes un saldo a favor de <strong>{formatCOP(balance.credit)}</strong>. El total a pagar no lo descuenta.
              La administración decidirá si lo aplica a tu próxima cuota o te lo devuelve.
            </p>
          ) : null}
          <BalanceList balance={balance} />
          <PayForm
            total={balance.total}
            minPartialPayment={balance.minPartialPayment}
            fees={balance.fees.map(({ feeId, period, kind, interest, capital }) => ({ feeId, period, kind, interest, capital }))}
          />
        </>
      )}
    </div>
  );
}
