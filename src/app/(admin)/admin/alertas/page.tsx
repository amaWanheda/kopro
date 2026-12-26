import { BellRing, Info } from "lucide-react";
import Link from "next/link";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatDateTime } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import { requireProjectSession } from "@/server/auth/staff-session";
import { listIbcNotices, missingCurrentIbc } from "@/server/ibc-notices";
import { isDianConfigured } from "@/server/invoicing/dian-env";
import { listPaymentAlerts, type PaymentAlertKind, type PaymentAlertRow } from "@/server/payments/alerts";

import { IbcNotices, MissingIbcAlert } from "./ibc-alerts";
import { ReprocessButton } from "./reprocess-button";
import { ReviewAlertButton } from "./review-button";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Alertas de pagos" };

const KIND: Record<PaymentAlertKind, { title: string; variant: "mint" | "rose" | "butter" }> = {
  credit: { title: "Saldo a favor", variant: "mint" },
  mismatch: { title: "Monto o referencia no coinciden", variant: "rose" },
  intent_closed: { title: "Pago aprobado de un intento cerrado", variant: "rose" },
  status_changed: { title: "La transacción cambió de estado", variant: "rose" },
  unprocessable: { title: "Pago pendiente de aplicar", variant: "butter" },
  reversal: { title: "Pago anulado y revertido", variant: "rose" },
  missing_parameter: { title: "Falta un parámetro de mora", variant: "butter" },
  invoice_failed: { title: "Factura electrónica no generada", variant: "rose" },
  dian_stale: { title: "Documento electrónico sin respuesta de la DIAN", variant: "butter" },
  reservation_refund: { title: "Devolución de una reserva", variant: "butter" },
};

function detail(alert: PaymentAlertRow): string {
  const amount = alert.amount === null ? "monto no exacto en pesos" : formatCOP(alert.amount);
  switch (alert.kind) {
    case "credit":
      if (alert.adjustmentKind === "credit_note") {
        return `Saldo a favor de ${formatCOP(alert.amount ?? 0)} por una rebaja con nota crédito. Motivo: ${alert.adjustmentReason ?? ""}. No se aplica solo: decide en el lote si lo aplicas a sus cuotas o lo devuelves.`;
      }
      return alert.adjustmentReason !== null
        ? `Saldo a favor por ajuste de ${formatCOP(alert.amount ?? 0)}: el capital o la mora ya pagados quedaron por encima de lo recalculado. Motivo del ajuste: ${alert.adjustmentReason}. No se aplica solo: decide en el lote si lo aplicas a sus cuotas o lo devuelves.`
        : `Excedente de ${formatCOP(alert.amount ?? 0)}. No se aplica solo: decide en el lote si lo aplicas a sus cuotas o lo devuelves.`;
    case "mismatch":
      return `Wompi informó ${amount}; se esperaba ${formatCOP(alert.expectedAmount ?? 0)}. No se aplicó nada.`;
    case "intent_closed":
      return `Wompi aprobó ${amount} para un intento ya cerrado. No se aplicó: revisa con Wompi.`;
    case "status_changed":
      return "Una transacción ya procesada volvió con otro estado. Revisa con Wompi.";
    case "unprocessable":
      return alert.applied
        ? `Pago de ${amount} aprobado y ya aplicado al reprocesarlo.`
        : `Pago de ${amount} aprobado en Wompi que aún no se aplica al saldo. Motivo: ${alert.reason ?? "falta información de mora"} Complétalo y pulsa «Reprocesar».`;
    case "reversal":
      if (alert.purpose === "reservation") {
        return `Wompi anuló el pago de una reserva por ${amount}. Se registró la reversión: no nace ninguna deuda en el lote.${alert.reason ? ` ${alert.reason}` : ""}`;
      }
      return `Wompi anuló un pago de ${amount} que ya estaba aplicado. Se revirtió con un ajuste: el lote vuelve a deber lo que cubría.${alert.reason ? ` ${alert.reason}` : ""}`;
    case "missing_parameter":
      return `Un residente no pudo ver su saldo ni pagar. Motivo: ${alert.reason ?? "falta información de mora"} Regístralo en Mora.`;
    case "invoice_failed":
      return `${alert.reason ?? "Una factura electrónica no se pudo generar."} Los pagos del lote no se ven afectados. Corrige el dato y vuelve a intentarlo.`;
    case "reservation_refund":
      return `Hay que devolver ${amount} al residente por el pago de una reserva.${alert.reason ? ` ${alert.reason}` : ""} Haz la devolución fuera de Kopro y regístrala en Reservas: así se cierra esta alerta.`;
    case "dian_stale":
      return `${alert.reason ?? "Un documento electrónico lleva más de 24 horas sin respuesta de la DIAN."} Kopro lo sigue consultando cada hora; si no cambia, revisa el estado en el portal de la DIAN.`;
  }
}

export default async function PaymentAlertsPage() {
  const session = await requireProjectSession();
  const canReview = hasRole(session.role, WRITE_ROLES);
  const db = getDb();
  const [alerts, ibcNotices, missingIbc] = await Promise.all([
    listPaymentAlerts(db, session),
    listIbcNotices(db),
    missingCurrentIbc(db),
  ]);
  // Sin las variables DIAN (p. ej. la app de pruebas), las facturas quedan pendientes sin alertas.
  const invoicingConfigured = isDianConfigured();

  return (
    <>
      <PageHeader
        title="Alertas de pagos"
        description="Pagos con saldo a favor, pendientes de aplicar, anulados o con inconsistencias frente a Wompi, y avisos del IBC. Márcalas como revisadas cuando las atiendas."
      />
      {invoicingConfigured ? null : (
        <p
          role="status"
          className="mb-6 flex items-start gap-2 rounded-xl bg-muted px-4 py-3 text-sm text-muted-foreground"
          data-testid="invoicing-not-configured"
        >
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            <span className="font-semibold text-foreground">Facturación electrónica no configurada en este entorno.</span> Los
            pagos se registran con normalidad y sus facturas quedan pendientes, sin alertas, hasta que se configure.
          </span>
        </p>
      )}
      {missingIbc || ibcNotices.length > 0 ? (
        <section className="mb-6 flex flex-col gap-3" aria-label="IBC">
          {missingIbc ? <MissingIbcAlert month={missingIbc} /> : null}
          <IbcNotices notices={ibcNotices} canReview={canReview} />
        </section>
      ) : null}
      {alerts.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 py-10 text-center">
            <BellRing className="size-8 text-muted-foreground" />
            <p className="font-semibold">Sin alertas</p>
            <p className="text-sm text-muted-foreground">Aquí aparecerán los pagos que requieran revisión.</p>
          </CardContent>
        </Card>
      ) : (
        <ul className="flex flex-col gap-3" aria-label="Alertas de pagos">
          {alerts.map((alert) => (
            <li key={alert.id}>
              <Card>
                <CardContent className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={KIND[alert.kind].variant}>{KIND[alert.kind].title}</Badge>
                      {alert.reviewedAt ? <Badge variant="outline">Revisada</Badge> : <Badge variant="butter">Pendiente</Badge>}
                    </div>
                    <p className="font-medium">{alert.lotLabel}</p>
                    <p className="text-sm text-muted-foreground">{detail(alert)}</p>
                    {alert.kind === "reservation_refund" && alert.refundPending ? (
                      <Button asChild size="sm" variant="outline" className="mt-1">
                        <Link href="/admin/reservas#devoluciones">Registrar en Reservas</Link>
                      </Button>
                    ) : null}
                    {alert.kind === "credit" ? (
                      <Button asChild size="sm" variant="outline" className="mt-1">
                        <Link href={`/admin/lotes/${alert.lotId}`}>Decidir en el lote</Link>
                      </Button>
                    ) : null}
                    <p className="text-xs text-muted-foreground">
                      {formatDateTime(alert.createdAt)}
                      {alert.transactionId
                        ? ` · Referencia ${alert.reference ?? "—"} · Transacción ${alert.transactionId}`
                        : null}
                    </p>
                  </div>
                  {canReview && !alert.reviewedAt ? (
                    alert.kind === "unprocessable" ? (
                      <ReprocessButton projectId={session.projectId} alertId={alert.id} />
                    ) : alert.kind === "reservation_refund" && alert.refundPending ? null : (
                      <ReviewAlertButton projectId={session.projectId} alertId={alert.id} />
                    )
                  ) : null}
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
