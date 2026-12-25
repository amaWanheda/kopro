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
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatDateTime, formatDay } from "@/lib/dates";
import { feeLabel } from "@/lib/fee-label";
import { formatCOP } from "@/lib/money";
import { requireProjectSession } from "@/server/auth/staff-session";
import { getLotAccount } from "@/server/lot-account";
import type { CreditMovement, LotCreditDetail } from "@/server/lot-credits";
import type { FeeBalance } from "@/server/payments/balance";

import { ApplyCreditDialog, CancelMovementDialog, RefundCreditDialog } from "./credit-forms";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Saldos del lote" };

const signed = (amount: number) => (amount > 0 ? `+${formatCOP(amount)}` : formatCOP(amount));

const REFUND_METHOD_LABELS = { bank_transfer: "Transferencia bancaria", other: "Otro" } as const;

export default async function LotAccountPage({ params }: PageProps<"/admin/lotes/[id]">) {
  const session = await requireProjectSession();
  const account = await getLotAccount(getDb(), session, (await params).id);
  if (!account) notFound();
  const { lot, balance, payments, adjustments, credits } = account;
  const canWrite = hasRole(session.role, WRITE_ROLES);
  const creditAvailable = credits.reduce((total, c) => total + c.available, 0);

  return (
    <>
      <PageHeader
        title={`Manzana ${lot.blockNumber} · Lote ${lot.lotNumber}`}
        description={`Saldos del lote al ${formatDay(account.asOf)} · ${LOT_STATUS_LABELS[lot.status]}`}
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
          <section aria-label="Saldo del lote" className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 lg:grid-cols-4">
            <StatCard label="Capital pendiente" value={formatCOP(balance.data.due.capital)} icon={Receipt} tone="sky" />
            <StatCard label="Mora" value={formatCOP(balance.data.due.interest)} icon={AlertTriangle} tone="rose" />
            <StatCard
              label="Total a pagar hoy"
              value={formatCOP(balance.data.due.total)}
              hint="Lo mismo que ve el residente"
              icon={Wallet}
              tone="lavender"
            />
            <StatCard
              label="Saldo a favor"
              value={formatCOP(creditAvailable)}
              {...(creditAvailable > 0 ? { hint: "Pendiente de decidir" } : {})}
              icon={PiggyBank}
              tone="mint"
            />
          </section>

          <Card className="mt-6">
            <CardHeader>
              <CardTitle>Por pagar hoy</CardTitle>
            </CardHeader>
            <CardContent>
              {balance.data.due.fees.length === 0 ? (
                <p className="text-sm text-muted-foreground">El lote no debe nada hoy.</p>
              ) : (
                <FeeTable label="Por pagar hoy" fees={balance.data.due.fees} testId="pending-fee" />
              )}
            </CardContent>
          </Card>

          {balance.data.upcoming.length > 0 ? (
            <Card className="mt-6">
              <CardHeader>
                <CardTitle>Próximas cuotas</CardTitle>
                <p className="text-sm text-muted-foreground">Ya generadas, aún no se cobran: no suman al total de hoy.</p>
              </CardHeader>
              <CardContent>
                <FeeTable label="Próximas cuotas" fees={balance.data.upcoming} testId="upcoming-fee" />
              </CardContent>
            </Card>
          ) : null}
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

      {credits.length > 0 ? (
        <Card className="mt-6">
          <CardHeader>
            <CardTitle>Saldos a favor</CardTitle>
            <p className="text-sm text-muted-foreground">
              No se aplican solos: la administración decide si los aplica a las cuotas o los devuelve.
            </p>
          </CardHeader>
          <CardContent>
            <ul className="divide-y" aria-label="Saldos a favor">
              {credits.map((credit) => (
                <CreditItem
                  key={credit.id}
                  credit={credit}
                  canWrite={canWrite}
                  projectId={session.projectId}
                  lotId={lot.id}
                  today={account.asOf}
                />
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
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
                        <Link href={`/admin/pagos/${p.id}`} className="inline-flex min-h-11 items-center font-medium break-all underline-offset-4 hover:underline lg:min-h-0">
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

function FeeTable({ label, fees, testId }: { label: string; fees: readonly FeeBalance[]; testId: string }) {
  return (
    <Table aria-label={label}>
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
        {fees.map((fee) => (
          <TableRow key={fee.feeId} data-testid={testId}>
            <TableCell>
              <Link href={`/admin/cuotas/${fee.feeId}`} className="font-medium underline-offset-4 hover:underline">
                {feeLabel(fee)}
              </Link>
              {fee.reason ? <p className="text-xs text-muted-foreground">Motivo: {fee.reason}</p> : null}
              {fee.note ? (
                <p className="max-w-sm text-xs break-words whitespace-pre-line text-muted-foreground" data-testid="lot-fee-note">
                  Nota: {fee.note}
                </p>
              ) : null}
              {fee.creditApplied > 0 ? (
                <p className="text-xs text-mint-ink">Saldo a favor aplicado: {formatCOP(fee.creditApplied)}</p>
              ) : null}
            </TableCell>
            <TableCell>{formatDay(fee.dueDate)}</TableCell>
            <TableCell>{formatDay(fee.graceUntil)}</TableCell>
            <TableCell className="text-right tabular-nums">{formatCOP(fee.capital)}</TableCell>
            <TableCell className="text-right tabular-nums">{formatCOP(fee.interest)}</TableCell>
            <TableCell className="text-right font-semibold tabular-nums">{formatCOP(fee.capital + fee.interest)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function originLabel(credit: LotCreditDetail) {
  const { origin } = credit;
  if (origin.kind === "payment") {
    return (
      <>
        Excedente del pago{" "}
        <Link href={`/admin/pagos/${origin.paymentId}`} className="underline-offset-4 hover:underline">
          {origin.reference ?? "sin referencia"}
        </Link>
      </>
    );
  }
  return (
    <>
      Ajuste a{" "}
      {origin.fee ? (
        <Link href={`/admin/cuotas/${origin.fee.id}`} className="underline-offset-4 hover:underline">
          {feeLabel(origin.fee)}
        </Link>
      ) : (
        "una cuota"
      )}
      {origin.reason ? `: ${origin.reason}` : null}
    </>
  );
}

function movementTitle(m: CreditMovement): string {
  switch (m.kind) {
    case "application":
      return `Aplicado a cuotas: ${formatCOP(m.amount)}`;
    case "refund":
      return `Devuelto: ${formatCOP(m.amount)}`;
    case "cancellation":
      return `Anulación: ${formatCOP(m.amount)} vuelve a estar disponible`;
  }
}

function CreditItem({
  credit,
  canWrite,
  projectId,
  lotId,
  today,
}: {
  credit: LotCreditDetail;
  canWrite: boolean;
  projectId: string;
  lotId: string;
  today: string;
}) {
  const decidable = canWrite && !credit.reversed;
  return (
    <li className="py-4 first:pt-0 last:pb-0" data-testid="lot-credit">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 text-sm">
          <p className="font-medium">{originLabel(credit)}</p>
          <p className="text-xs text-muted-foreground">
            {formatDateTime(credit.creditedAt)} · Valor {formatCOP(credit.amount)}
          </p>
          {credit.reversed ? (
            <p className="mt-1 text-xs text-destructive">Wompi anuló el pago que lo originó: ya no cuenta.</p>
          ) : null}
        </div>
        <div className="shrink-0 text-left sm:text-right">
          <p className="text-xs text-muted-foreground">Disponible</p>
          <p className="text-lg font-semibold tabular-nums" data-testid="credit-available">
            {formatCOP(credit.available)}
          </p>
          {credit.available > 0 ? <Badge variant="butter">Pendiente de decidir</Badge> : null}
        </div>
      </div>
      {decidable && credit.available > 0 ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <ApplyCreditDialog projectId={projectId} lotId={lotId} creditId={credit.id} available={credit.available} />
          <RefundCreditDialog projectId={projectId} lotId={lotId} creditId={credit.id} available={credit.available} today={today} />
        </div>
      ) : null}
      {credit.movements.length > 0 ? (
        <ol className="mt-3 space-y-2 border-l pl-4 text-sm" aria-label="Historial del saldo a favor">
          {credit.movements.map((m) => (
            <li key={m.id} data-testid="credit-movement" className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <p className={m.cancelledBy ? "font-medium line-through" : "font-medium"}>{movementTitle(m)}</p>
                {m.kind === "application" ? (
                  <ul className="text-xs text-muted-foreground">
                    {m.applications.map((a) => (
                      <li key={a.feeId}>
                        {feeLabel(a)}: mora {formatCOP(a.interest)} · capital {formatCOP(a.capital)}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {m.kind === "refund" && m.refundedOn && m.refundMethod ? (
                  <p className="text-xs text-muted-foreground">
                    {formatDay(m.refundedOn)} · {REFUND_METHOD_LABELS[m.refundMethod]} · Ref. {m.refundReference}
                  </p>
                ) : null}
                {m.note ? <p className="text-xs break-words text-muted-foreground">{m.kind === "cancellation" ? "Motivo" : "Nota"}: {m.note}</p> : null}
                <p className="text-xs text-muted-foreground">
                  {formatDateTime(m.createdAt)} · {m.createdBy}
                </p>
                {m.cancelledBy ? (
                  <p className="text-xs text-muted-foreground">Anulado el {formatDateTime(m.cancelledBy.createdAt)}</p>
                ) : null}
              </div>
              {decidable && m.kind !== "cancellation" && !m.cancelledBy ? (
                <CancelMovementDialog
                  projectId={projectId}
                  lotId={lotId}
                  movementId={m.id}
                  description={`${movementTitle(m)}.`}
                />
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </li>
  );
}
