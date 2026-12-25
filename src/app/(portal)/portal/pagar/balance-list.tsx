import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDay } from "@/lib/dates";
import { feeLabel } from "@/lib/fee-label";
import { formatCOP } from "@/lib/money";
import type { ResidentBalance } from "@/server/payments/lot-fees";

/**
 * Total a pagar y, debajo, un recuadro por cuota visible con capital, mora al
 * día de hoy y total. Solo muestra lo que calculó el servidor.
 */
export function BalanceList({ balance }: { balance: ResidentBalance }) {
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardContent className="@container flex flex-col gap-1 py-5">
          <p className="text-sm font-semibold text-muted-foreground">Total a pagar</p>
          <p className="text-[clamp(1.75rem,12.5cqi,2.25rem)] font-semibold tracking-tight whitespace-nowrap" data-testid="balance-total">
            {formatCOP(balance.total)}
          </p>
          <p className="text-sm text-muted-foreground">
            Capital <span data-testid="balance-capital">{formatCOP(balance.capital)}</span> · Intereses de mora{" "}
            <span data-testid="balance-interest">{formatCOP(balance.interest)}</span>
          </p>
        </CardContent>
      </Card>

      <ul className="flex flex-col gap-4" aria-label="Cuotas pendientes">
        {balance.fees.map((fee) => (
          <li key={fee.feeId}>
            <Card data-testid="fee-card">
              <CardHeader>
                <CardTitle className="text-base">{feeLabel(fee)}</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                {fee.reason ? (
                  <p className="text-sm text-muted-foreground" data-testid="fine-reason">
                    Motivo: {fee.reason}
                  </p>
                ) : null}
                {fee.note ? (
                  <p className="text-sm break-words whitespace-pre-line text-muted-foreground" data-testid="fee-note">
                    Nota: {fee.note}
                  </p>
                ) : null}
                <p className="text-xs text-muted-foreground">
                  Vence el {formatDay(fee.dueDate)}
                  {fee.kind === "ordinary" ? ` · sin intereses hasta el ${formatDay(fee.graceUntil)}` : " · no genera intereses"}
                </p>
                {fee.creditApplied > 0 ? (
                  <p className="text-xs text-mint-ink">Tu saldo a favor ya cubrió {formatCOP(fee.creditApplied)}.</p>
                ) : null}
                <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 rounded-xl bg-lavender px-4 py-3 text-sm [&_dd]:whitespace-nowrap [&_dd]:tabular-nums">
                  <dt className="text-lavender-ink">Capital</dt>
                  <dd className="text-right">{formatCOP(fee.capital)}</dd>
                  <dt className="text-lavender-ink">Mora al día de hoy</dt>
                  <dd className="text-right">{formatCOP(fee.interest)}</dd>
                  <dt className="pt-1 font-semibold text-lavender-ink">Total</dt>
                  <dd className="pt-1 text-right text-lg font-semibold">{formatCOP(fee.capital + fee.interest)}</dd>
                </dl>
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}
