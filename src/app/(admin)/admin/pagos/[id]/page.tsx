import { ArrowLeft, FileText, ReceiptText } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { PaymentStatusBadge } from "@/components/payments/payment-status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ADJUSTMENT_KIND_LABELS } from "@/config/adjustments";
import { FEE_CONCEPT_LABELS } from "@/config/fees";
import { getDb } from "@/db/client";
import { formatDateTime, formatPeriodDay } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import { requireProjectSession } from "@/server/auth/staff-session";
import { findPaymentInvoice } from "@/server/invoicing/invoice-detail";
import { getPaymentDetail } from "@/server/payments/records";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Detalle del pago" };

const AUDIT_ACTOR_LABELS = { user: "Administración", resident: "Residente", system: "Sistema" } as const;

const ACTIONS: Record<string, string> = {
  "payment_intent.created": "Intento de pago creado",
  "payment_intent.closed": "Intento cerrado",
  "payment_intent.mismatch": "Datos de Wompi no coinciden",
  "payment.approved": "Pago aplicado",
  "payment.unapplied": "Aprobado, pendiente de aplicar",
  "payment.reprocessed": "Reprocesado",
  "payment.reversed": "Anulado por Wompi y revertido",
  "payment.status_changed": "Cambio de estado en Wompi",
  "lot_credit.created": "Saldo a favor generado",
  "payment_alert.reviewed": "Alerta revisada",
};

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-semibold break-all">{children}</dd>
    </>
  );
}

export default async function PaymentDetailPage({ params }: PageProps<"/admin/pagos/[id]">) {
  const session = await requireProjectSession();
  const { id } = await params;
  const db = getDb();
  const detail = await getPaymentDetail(db, session, id);
  if (!detail) notFound();
  const invoice = await findPaymentInvoice(db, session, detail.record.id);
  const { record, allocations, adjustments, audit } = detail;
  const reversal = adjustments.find((a) => a.kind === "payment_reversal");

  return (
    <>
      <PageHeader
        title={`Pago ${record.reference}`}
        description={`Manzana ${record.blockNumber} · Lote ${record.lotNumber} · ${record.residentName}`}
        actions={
          <>
            <Button asChild variant="outline">
              <Link href="/admin/pagos">
                <ArrowLeft /> Volver a pagos
              </Link>
            </Button>
            {record.receiptNumber !== null && (record.status === "applied" || record.status === "reversed") ? (
              <Button asChild>
                <Link href={`/admin/pagos/${record.id}/comprobante`}>
                  <ReceiptText /> Ver comprobante
                </Link>
              </Button>
            ) : null}
            {invoice ? (
              <Button asChild variant="outline">
                <Link href={`/admin/pagos/facturas/${invoice.id}`}>
                  <FileText /> Factura {invoice.prefix}
                  {invoice.number}
                </Link>
              </Button>
            ) : null}
          </>
        }
      />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card className="self-start">
          <CardHeader>
            <CardTitle>Resumen</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3 text-sm">
              <Row label="Estado">
                <PaymentStatusBadge status={record.status} />
              </Row>
              <Row label="Fecha">{formatDateTime(record.date)}</Row>
              <Row label="Monto">{formatCOP(record.amount)}</Row>
              <Row label="Capital">{formatCOP(record.capital)}</Row>
              <Row label="Intereses">{formatCOP(record.interest)}</Row>
              <Row label="Saldo a favor generado">{formatCOP(record.credit)}</Row>
              {record.reservation > 0 ? (
                <Row label="Reserva">
                  {formatCOP(record.reservation)}
                  {record.zoneName ? <span className="block text-xs text-muted-foreground">{record.zoneName}</span> : null}
                </Row>
              ) : null}
              <Row label="Comprobante">
                {record.receiptNumber === null ? (
                  "—"
                ) : (
                  <span data-testid="receipt">
                    n.º {record.receiptNumber}
                    {reversal ? (
                      <>
                        {" "}
                        <Badge variant="rose">Anulado</Badge>{" "}
                        <a href={`#ajuste-${reversal.id}`} className="text-xs underline">
                          Ver ajuste de reversión
                        </a>
                      </>
                    ) : null}
                  </span>
                )}
              </Row>
              <Row label="Transacción Wompi">
                <span className="font-mono text-xs">{record.transactionId}</span>
              </Row>
              <Row label="Medio de pago">{record.paymentMethod ?? "—"}</Row>
            </dl>
          </CardContent>
        </Card>

        <Card className="self-start">
          <CardHeader>
            <CardTitle>Imputación por cuota</CardTitle>
          </CardHeader>
          <CardContent>
            {allocations.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {record.reservation > 0
                  ? "Pago de una reserva: no se imputa a cuotas ni deja saldo a favor."
                  : record.paymentId
                    ? "El pago no imputó a cuotas: todo quedó como saldo a favor."
                    : "Sin imputación: el pago no se aplicó."}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm" aria-label="Imputación por cuota">
                  <thead>
                    <tr className="text-left text-xs text-muted-foreground">
                      <th className="pb-2 font-medium">Cuota</th>
                      <th className="pb-2 text-right font-medium">Intereses</th>
                      <th className="pb-2 text-right font-medium">Capital</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {allocations.map((a) => (
                      <tr key={a.feeId}>
                        <td className="py-2">
                          {FEE_CONCEPT_LABELS[a.kind]} · {formatPeriodDay(a.period)}
                        </td>
                        <td className="py-2 pl-3 text-right whitespace-nowrap tabular-nums">{formatCOP(a.interest)}</td>
                        <td className="py-2 pl-3 text-right whitespace-nowrap tabular-nums">{formatCOP(a.capital)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="self-start">
          <CardHeader>
            <CardTitle>Ajustes enlazados</CardTitle>
          </CardHeader>
          <CardContent>
            {adjustments.length === 0 ? (
              <p className="text-sm text-muted-foreground">Sin ajustes.</p>
            ) : (
              <ul className="space-y-3 text-sm" aria-label="Ajustes enlazados">
                {adjustments.map((a) => (
                  <li key={a.id} id={`ajuste-${a.id}`} className="rounded-xl bg-muted/70 p-3">
                    <p className="font-semibold">
                      {ADJUSTMENT_KIND_LABELS[a.kind]} · {formatCOP(a.amount)}
                    </p>
                    <p className="text-muted-foreground">{a.reason}</p>
                    {a.kind === "payment_reversal" ? (
                      <p className="text-xs text-muted-foreground">
                        Revierte intereses {formatCOP(a.reversedInterest ?? 0)}, capital {formatCOP(a.reversedCapital ?? 0)} y saldo a
                        favor {formatCOP(a.reversedCredit ?? 0)}.
                      </p>
                    ) : null}
                    <p className="text-xs text-muted-foreground">
                      {formatDateTime(a.createdAt)} · Id {a.id}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card className="self-start">
          <CardHeader>
            <CardTitle>Historial (bitácora)</CardTitle>
          </CardHeader>
          <CardContent>
            <ol className="space-y-3 text-sm" aria-label="Historial del pago">
              {audit.map((entry) => (
                <li key={entry.id} className="border-l-2 pl-3">
                  <p className="font-semibold">{ACTIONS[entry.action] ?? entry.action}</p>
                  <p className="text-xs text-muted-foreground">
                    {formatDateTime(entry.createdAt)} · {AUDIT_ACTOR_LABELS[entry.actorType]}
                  </p>
                  {entry.after ? (
                    <details className="mt-1 text-xs">
                      <summary className="cursor-pointer text-muted-foreground">Antes y después</summary>
                      <pre className="mt-1 overflow-x-auto rounded-lg bg-muted p-2">
                        {JSON.stringify({ antes: entry.before, despues: entry.after }, null, 2)}
                      </pre>
                    </details>
                  ) : null}
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
