import { AlertTriangle, ArrowLeft, PiggyBank, Receipt, Wallet } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { PaymentStatusBadge } from "@/components/payments/payment-status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { StatCard } from "@/components/ui/stat-card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { LOT_STATUS_LABELS } from "@/config/lots";
import { getDb } from "@/db/client";
import { formatDateTime, formatDay } from "@/lib/dates";
import { feeLabel } from "@/lib/fee-label";
import { formatCOP } from "@/lib/money";
import { requireProjectSession } from "@/server/auth/staff-session";
import { getLotAccount } from "@/server/lot-account";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Estado de cuenta del lote" };

const signed = (amount: number) => (amount > 0 ? `+${formatCOP(amount)}` : formatCOP(amount));

export default async function LotAccountPage({ params }: PageProps<"/admin/lotes/[id]">) {
  const session = await requireProjectSession();
  const account = await getLotAccount(getDb(), session, (await params).id);
  if (!account) notFound();
  const { lot, balance, payments, adjustments } = account;

  return (
    <>
      <PageHeader
        title={`Manzana ${lot.blockNumber} · Lote ${lot.lotNumber}`}
        description={`Estado de cuenta al ${formatDay(account.asOf)} · ${LOT_STATUS_LABELS[lot.status]}`}
        actions={
          <Button asChild variant="outline">
            <Link href="/admin/lotes">
              <ArrowLeft /> Volver a lotes
            </Link>
          </Button>
        }
      />

      {balance.ok ? (
        <>
          <section aria-label="Saldo del lote" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label="Capital pendiente" value={formatCOP(balance.data.capital)} icon={Receipt} tone="sky" />
            <StatCard label="Mora" value={formatCOP(balance.data.interest)} icon={AlertTriangle} tone="rose" />
            <StatCard label="Total a pagar hoy" value={formatCOP(balance.data.total)} icon={Wallet} tone="lavender" />
            <StatCard
              label="Saldo a favor"
              value={formatCOP(balance.data.credit)}
              hint="Se aplica solo a la próxima cuota"
              icon={PiggyBank}
              tone="mint"
            />
          </section>

          <Card className="mt-6">
            <CardHeader>
              <CardTitle>Cuotas pendientes</CardTitle>
            </CardHeader>
            <CardContent>
              {balance.data.fees.length === 0 ? (
                <p className="text-sm text-muted-foreground">El lote está al día.</p>
              ) : (
                <Table aria-label="Cuotas pendientes">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Concepto</TableHead>
                      <TableHead>Vence</TableHead>
                      <TableHead>Sin mora hasta</TableHead>
                      <TableHead className="text-right">Capital</TableHead>
                      <TableHead className="text-right">Mora</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {balance.data.fees.map((fee) => (
                      <TableRow key={fee.feeId} data-testid="pending-fee">
                        <TableCell>
                          <Link href={`/admin/cuotas/${fee.feeId}`} className="font-medium underline-offset-4 hover:underline">
                            {feeLabel(fee)}
                          </Link>
                          {fee.reason ? <p className="text-xs text-muted-foreground">Motivo: {fee.reason}</p> : null}
                        </TableCell>
                        <TableCell>{formatDay(fee.dueDate)}</TableCell>
                        <TableCell>{formatDay(fee.graceUntil)}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatCOP(fee.capital)}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatCOP(fee.interest)}</TableCell>
                        <TableCell className="text-right font-semibold tabular-nums">
                          {formatCOP(fee.capital + fee.interest)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </>
      ) : (
        <div
          role="alert"
          data-testid="missing-parameter"
          className="flex flex-col items-start gap-3 rounded-2xl border border-destructive/40 bg-card p-5 sm:flex-row sm:items-center sm:justify-between"
        >
          <div>
            <p className="font-semibold">No se puede calcular el saldo de este lote.</p>
            <p className="text-sm text-muted-foreground">{balance.missingParameter}</p>
          </div>
          <Button asChild>
            <Link href="/admin/mora">Registrar en Mora</Link>
          </Button>
        </div>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card className="self-start">
          <CardHeader>
            <CardTitle>Pagos</CardTitle>
          </CardHeader>
          <CardContent>
            {payments.length === 0 ? (
              <p className="text-sm text-muted-foreground">Este lote no tiene pagos.</p>
            ) : (
              <ol className="divide-y text-sm" aria-label="Pagos">
                {payments.map((p) => (
                  <li key={p.id} className="py-3 first:pt-0 last:pb-0" data-testid="lot-payment">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <Link href={`/admin/pagos/${p.id}`} className="font-medium underline-offset-4 hover:underline">
                          {p.reference}
                        </Link>
                        <p className="text-xs text-muted-foreground">{formatDateTime(p.date)}</p>
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="font-semibold tabular-nums">{formatCOP(p.amount)}</p>
                        <PaymentStatusBadge status={p.status} />
                      </div>
                    </div>
                    <ul className="mt-2 space-y-1 text-xs text-muted-foreground" aria-label={`Imputación de ${p.reference}`}>
                      {p.allocations.map((a) => (
                        <li key={a.feeId} className="flex justify-between gap-3">
                          <span>{feeLabel(a)}</span>
                          <span className="tabular-nums">
                            Mora {formatCOP(a.interest)} · Capital {formatCOP(a.capital)}
                          </span>
                        </li>
                      ))}
                      {p.credit > 0 ? (
                        <li className="flex justify-between gap-3">
                          <span>Saldo a favor</span>
                          <span className="tabular-nums">{formatCOP(p.credit)}</span>
                        </li>
                      ) : null}
                    </ul>
                    {p.reversalReason ? (
                      <p className="mt-1 text-xs text-muted-foreground">Anulado: {p.reversalReason}</p>
                    ) : null}
                  </li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>

        <Card className="self-start">
          <CardHeader>
            <CardTitle>Ajustes</CardTitle>
          </CardHeader>
          <CardContent>
            {adjustments.length === 0 ? (
              <p className="text-sm text-muted-foreground">Este lote no tiene ajustes.</p>
            ) : (
              <ol className="divide-y text-sm" aria-label="Ajustes">
                {adjustments.map((a) => (
                  <li key={a.id} className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0" data-testid="lot-adjustment">
                    <div className="min-w-0">
                      <p className="font-medium">
                        {a.fee ? (
                          <Link href={`/admin/cuotas/${a.fee.id}`} className="underline-offset-4 hover:underline">
                            {feeLabel(a.fee)}
                          </Link>
                        ) : (
                          <>Anulación del pago {a.paymentReference}</>
                        )}
                      </p>
                      <p className="break-words">{a.reason}</p>
                      <p className="text-xs text-muted-foreground">{formatDateTime(a.createdAt)}</p>
                      {a.credit > 0 ? (
                        <p className="mt-1 text-xs font-semibold text-mint-ink" data-testid="adjustment-credit">
                          Saldo a favor por ajuste: {formatCOP(a.credit)} (capital {formatCOP(a.creditCapital)}, mora{" "}
                          {formatCOP(a.credit - a.creditCapital)})
                        </p>
                      ) : null}
                    </div>
                    <Badge variant={a.amount > 0 ? "rose" : "mint"} className="shrink-0">
                      {signed(a.amount)}
                    </Badge>
                  </li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
