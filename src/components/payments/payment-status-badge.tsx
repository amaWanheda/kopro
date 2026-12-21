import { Badge } from "@/components/ui/badge";
import { PAYMENT_RECORD_STATUS_LABELS, type PaymentRecordStatus } from "@/config/payments";

const VARIANTS: Record<PaymentRecordStatus, "mint" | "butter" | "rose" | "outline"> = {
  applied: "mint",
  unapplied: "butter",
  reversed: "rose",
  declined: "outline",
};

/** Estado de un pago (derivado: el comprobante nunca se edita). */
export function PaymentStatusBadge({ status }: { status: PaymentRecordStatus }) {
  return (
    <Badge variant={VARIANTS[status]} data-testid="payment-status">
      {PAYMENT_RECORD_STATUS_LABELS[status]}
    </Badge>
  );
}
