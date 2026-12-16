import { Badge } from "@/components/ui/badge";

export type PaymentStatus = "aprobado" | "pendiente" | "rechazado";

const statusConfig: Record<PaymentStatus, { label: string; variant: "mint" | "butter" | "rose" }> = {
  aprobado: { label: "Aprobado", variant: "mint" },
  pendiente: { label: "Pendiente", variant: "butter" },
  rechazado: { label: "Rechazado", variant: "rose" },
};

export function PaymentStatusBadge({ status }: { status: PaymentStatus }) {
  const c = statusConfig[status];
  return <Badge variant={c.variant}>{c.label}</Badge>;
}

export const paymentStatusLabels: Record<PaymentStatus, string> = {
  aprobado: statusConfig.aprobado.label,
  pendiente: statusConfig.pendiente.label,
  rechazado: statusConfig.rechazado.label,
};
