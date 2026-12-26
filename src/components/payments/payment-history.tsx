import { ReceiptText } from "lucide-react";
import Link from "next/link";

import { formatDate } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { LotPaymentHistoryRow } from "@/server/payments/records";

import { PaymentStatusBadge } from "./payment-status-badge";

/** Motivo que ve el residente cuando un pago se anuló. */
const reversalText = (reason: string | null) =>
  `Anulado: ${reason ?? "la pasarela anuló el pago"}.`;

/** Historial de pagos del lote para el portal. El anulado se muestra como «Anulado» con su motivo. */
export function PaymentHistory({
  rows,
  compact = false,
}: {
  rows: LotPaymentHistoryRow[];
  compact?: boolean;
}) {
  if (rows.length === 0) {
    return (
      <p className="px-2 py-6 text-center text-sm text-muted-foreground">
        Aún no hay pagos registrados.
      </p>
    );
  }
  return (
    <ul
      className={cn(compact ? "flex flex-col gap-2" : "divide-y")}
      aria-label="Historial de pagos"
    >
      {rows.map((h) => (
        <li
          key={h.id}
          id={`pago-${h.id}`}
          className={cn(
            "flex items-center gap-3",
            compact ? "rounded-xl bg-muted/70 p-3" : "px-2 py-4",
          )}
        >
          <span
            className={cn(
              "grid shrink-0 place-items-center rounded-2xl",
              compact ? "size-9 rounded-full" : "size-11",
              h.status === "reversed"
                ? "bg-rose text-rose-ink"
                : "bg-mint text-mint-ink",
            )}
          >
            <ReceiptText className={compact ? "size-4" : "size-5"} />
          </span>
          <div className="min-w-0 flex-1">
            <p
              className={cn(
                "truncate font-semibold",
                compact && "text-sm",
                h.status === "reversed" && "line-through",
              )}
            >
              {h.receiptNumber === null
                ? "Pago en Wompi"
                : `Comprobante n.º ${h.receiptNumber}`}
            </p>
            <p className="text-xs break-all text-muted-foreground">
              {h.zoneName ? `Reserva · ${h.zoneName} · ` : null}
              {formatDate(h.date)} · Ref. {h.reference}
            </p>
            {h.status === "reversed" ? (
              <p
                className="text-xs text-rose-ink"
                data-testid="reversal-reason"
              >
                {reversalText(h.reversalReason)}
              </p>
            ) : null}
            {h.status === "unapplied" ? (
              <p className="text-xs text-muted-foreground">
                Recibido; la administración lo aplicará a tu saldo.
              </p>
            ) : null}
            {h.receiptNumber !== null && !compact ? (
              <Link
                href={`/portal/pagos/${h.id}/comprobante`}
                className="inline-flex min-h-11 items-center text-xs font-semibold text-primary underline-offset-2 hover:underline lg:min-h-0"
              >
                Ver comprobante n.º {h.receiptNumber}
              </Link>
            ) : null}
          </div>
          <div className="flex flex-col items-end gap-1">
            <span className={cn("font-semibold", compact && "text-sm")}>
              {formatCOP(h.amount)}
            </span>
            {compact ? null : <PaymentStatusBadge status={h.status} />}
          </div>
        </li>
      ))}
    </ul>
  );
}
