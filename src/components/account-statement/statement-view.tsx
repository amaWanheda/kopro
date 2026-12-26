import { AlertTriangle, CalendarClock, Download, PiggyBank, Receipt, Wallet } from "lucide-react";

import { PaymentStatusBadge } from "@/components/payments/payment-status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { StatCard } from "@/components/ui/stat-card";
import { LOT_STATUS_LABELS } from "@/config/lots";
import { formatDateTime, formatDay } from "@/lib/dates";
import { feeLabel } from "@/lib/fee-label";
import { formatCOP } from "@/lib/money";
import type { StatementPeriod } from "@/lib/validation/account-statement";
import type { AccountStatement, StatementCreditMovement, StatementFee } from "@/server/account-statement";

/**
 * Estado de cuenta en pantalla, el mismo en el panel y en el portal. Sin tablas
 * anchas: en el celular la página no se desplaza a lo ancho.
 */

const signed = (amount: number) => (amount > 0 ? `+${formatCOP(amount)}` : formatCOP(amount));

const MOVEMENT_LABELS: Record<StatementCreditMovement["kind"], string> = {
  application: "Aplicado a cuotas",
  refund: "Devuelto",
  cancellation: "Anulación (vuelve a estar disponible)",
};

/** Filtro por mes inicial y final (GET: la URL guarda el periodo). */
export function StatementFilter({ action, period }: { action: string; period: StatementPeriod }) {
  return (
    <form action={action} method="get" className="flex flex-col gap-3 sm:flex-row sm:items-end" aria-label="Periodo">
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="statement-from">Desde</Label>
        <Input id="statement-from" name="from" type="month" defaultValue={period.from} required />
      </div>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="statement-to">Hasta</Label>
        <Input id="statement-to" name="to" type="month" defaultValue={period.to} required />
      </div>
      <Button type="submit" variant="outline">
        Ver periodo
      </Button>
    </form>
  );
}

/** Descarga: con <a> para que Next no la precargue. */
export function DownloadStatementButton({ href, period }: { href: string; period: StatementPeriod }) {
  return (
    <Button asChild>
      <a href={`${href}?${new URLSearchParams(period)}`} download>
        <Download /> Descargar PDF
      </a>
    </Button>
  );
}

export function StatementView({ statement }: { statement: AccountStatement }) {
  const { summary, lot } = statement;
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <section aria-label="Datos del estado de cuenta" className="grid gap-1 text-sm">
        <p>
          <span className="font-semibold">{statement.projectName}</span> · Manzana {lot.blockNumber} · Lote {lot.lotNumber} ·{" "}
          {LOT_STATUS_LABELS[lot.status]}
        </p>
        <p className="text-muted-foreground" data-testid="statement-residents">
          {statement.residentNames.length > 1 ? "Residentes" : "Residente"}: {statement.residentNames.join(", ") || "Sin residente"}
        </p>
        <p className="flex items-center gap-1.5 text-muted-foreground">
          <CalendarClock className="size-4 shrink-0" /> Corte al {formatDay(statement.asOf)}
        </p>
      </section>

      <section aria-label="Resumen" className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Capital pendiente" value={formatCOP(summary.capital)} icon={Receipt} tone="sky" />
        <StatCard label="Mora" value={formatCOP(summary.interest)} icon={AlertTriangle} tone="rose" />
        <StatCard label="Total a pagar hoy" value={formatCOP(summary.total)} icon={Wallet} tone="lavender" />
        <StatCard
          label="Saldo a favor"
          value={formatCOP(summary.credit)}
          {...(summary.credit > 0 ? { hint: "No descuenta el total" } : {})}
          icon={PiggyBank}
          tone="mint"
        />
      </section>

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>Cuotas y multas</CardTitle>
          <p className="text-sm text-muted-foreground">Del periodo, más las anteriores que aún deben algo.</p>
        </CardHeader>
        <CardContent>
          <FeeList fees={statement.fees} empty="No hay cuotas en el periodo." testId="statement-fee" />
        </CardContent>
      </Card>

      {statement.upcoming.length > 0 ? (
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle>Próximas cuotas</CardTitle>
            <p className="text-sm text-muted-foreground">Ya generadas, aún no se cobran: no suman al total de hoy.</p>
          </CardHeader>
          <CardContent>
            <FeeList fees={statement.upcoming} empty="" testId="statement-upcoming" />
          </CardContent>
        </Card>
      ) : null}

      <div className="grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-2">
        <Card className="min-w-0 self-start">
          <CardHeader>
            <CardTitle>Pagos</CardTitle>
            <p className="text-sm text-muted-foreground">
              Aplicados en el periodo: {formatCOP(statement.paymentsTotal)}. Los anulados no suman.
            </p>
          </CardHeader>
          <CardContent>
            {statement.payments.length === 0 ? (
              <p className="text-sm text-muted-foreground">No hay pagos en el periodo.</p>
            ) : (
              <ol className="divide-y text-sm" aria-label="Pagos">
                {statement.payments.map((p) => (
                  <li key={p.id} className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0" data-testid="statement-payment">
                    <div className="min-w-0">
                      <p className="font-medium break-all">{p.reference}</p>
                      <p className="text-xs text-muted-foreground">
                        {formatDateTime(p.date)}
                        {p.receiptNumber !== null ? ` · Comprobante No. ${p.receiptNumber}` : null}
                      </p>
                      {p.credit > 0 ? <p className="text-xs text-mint-ink">Saldo a favor: {formatCOP(p.credit)}</p> : null}
                      {p.reversalReason ? <p className="text-xs text-muted-foreground">{p.reversalReason}</p> : null}
                    </div>
                    <div className="shrink-0 text-right">
                      <p className={p.status === "reversed" ? "font-semibold tabular-nums line-through" : "font-semibold tabular-nums"}>
                        {formatCOP(p.amount)}
                      </p>
                      <PaymentStatusBadge status={p.status} />
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>

        {statement.reservationPayments.length > 0 ? (
          <Card className="min-w-0 self-start">
            <CardHeader>
              <CardTitle>Pagos de reservas</CardTitle>
              <p className="text-sm text-muted-foreground">
                Aplicados en el periodo: {formatCOP(statement.reservationPaymentsTotal)}. No cambian los saldos de las cuotas; los
                anulados no suman.
              </p>
            </CardHeader>
            <CardContent>
              <ol className="divide-y text-sm" aria-label="Pagos de reservas">
                {statement.reservationPayments.map((p) => (
                  <li key={p.id} className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0" data-testid="statement-reservation-payment">
                    <div className="min-w-0">
                      <p className="font-medium">Reserva · {p.zoneName}</p>
                      <p className="text-xs break-all text-muted-foreground">
                        {formatDateTime(p.date)} · {p.reference}
                        {p.receiptNumber !== null ? ` · Comprobante No. ${p.receiptNumber}` : null}
                      </p>
                      {p.reversalReason ? <p className="text-xs text-muted-foreground">{p.reversalReason}</p> : null}
                    </div>
                    <div className="shrink-0 text-right">
                      <p className={p.status === "reversed" ? "font-semibold tabular-nums line-through" : "font-semibold tabular-nums"}>
                        {formatCOP(p.amount)}
                      </p>
                      <PaymentStatusBadge status={p.status} />
                    </div>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        ) : null}

        <Card className="min-w-0 self-start">
          <CardHeader>
            <CardTitle>Ajustes</CardTitle>
          </CardHeader>
          <CardContent>
            {statement.adjustments.length === 0 ? (
              <p className="text-sm text-muted-foreground">No hay ajustes en el periodo.</p>
            ) : (
              <ol className="divide-y text-sm" aria-label="Ajustes">
                {statement.adjustments.map((a) => (
                  <li key={a.id} className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0" data-testid="statement-adjustment">
                    <div className="min-w-0">
                      <p className="font-medium">{a.fee ? feeLabel(a.fee) : `Anulación del pago ${a.paymentReference ?? ""}`}</p>
                      <p className="break-words">{a.reason}</p>
                      <p className="text-xs text-muted-foreground">{formatDateTime(a.date)}</p>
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

      <Card className="min-w-0">
        <CardHeader>
          <CardTitle>Saldos a favor</CardTitle>
          <p className="text-sm text-muted-foreground">
            No se aplican solos: la administración decide si los aplica a las cuotas o los devuelve.
          </p>
        </CardHeader>
        <CardContent>
          {statement.credits.length === 0 ? (
            <p className="text-sm text-muted-foreground">No hay saldos a favor en el periodo.</p>
          ) : (
            <ul className="divide-y text-sm" aria-label="Saldos a favor">
              {statement.credits.map((c) => (
                <li key={c.id} className="py-3 first:pt-0 last:pb-0" data-testid="statement-credit">
                  <p className="font-medium break-words">
                    {c.origin.kind === "payment"
                      ? `Excedente del pago ${c.origin.reference ?? ""}`
                      : `Ajuste${c.origin.reason ? `: ${c.origin.reason}` : ""}`}
                  </p>
                  <p className="text-xs text-muted-foreground">{formatDay(c.date)}</p>
                  <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-4 [&_dd]:tabular-nums">
                    <Amount label="Valor" value={c.amount} />
                    <Amount label="Aplicado" value={c.applied} />
                    <Amount label="Devuelto" value={c.refunded} />
                    <Amount label="Disponible" value={c.available} strong />
                  </dl>
                  {c.movements.length > 0 ? (
                    <ul className="mt-2 space-y-1 border-l pl-3 text-xs text-muted-foreground" aria-label="Movimientos del saldo a favor">
                      {c.movements.map((m) => (
                        <li key={m.id} className={m.cancelled ? "line-through" : undefined}>
                          {formatDateTime(m.date)} · {MOVEMENT_LABELS[m.kind]}: {formatCOP(m.amount)}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Amount({ label, value, strong = false }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={strong ? "font-semibold" : undefined}>{formatCOP(value)}</dd>
    </div>
  );
}

function FeeList({ fees, empty, testId }: { fees: readonly StatementFee[]; empty: string; testId: string }) {
  if (fees.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="divide-y" aria-label="Cuotas">
      {fees.map((fee) => (
        <li key={fee.feeId} className="py-3 first:pt-0 last:pb-0" data-testid={testId}>
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-medium">{feeLabel(fee)}</p>
            {fee.beforePeriod ? <Badge variant="butter">Anterior al periodo</Badge> : null}
          </div>
          {fee.reason ? <p className="text-xs break-words text-muted-foreground">Motivo: {fee.reason}</p> : null}
          {fee.note ? (
            <p className="text-xs break-words whitespace-pre-line text-muted-foreground" data-testid="statement-fee-note">
              Nota: {fee.note}
            </p>
          ) : null}
          <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-3 lg:grid-cols-6 [&_dd]:tabular-nums">
            <Amount label="Valor" value={fee.amount} />
            <Amount label="Ajustes" value={fee.adjustments} />
            <Amount label="Mora causada" value={fee.accruedInterest} />
            <Amount label="Pagado" value={fee.paid} />
            <Amount label="Mora pendiente" value={fee.pendingInterest} />
            <Amount label="Pendiente" value={fee.pendingCapital + fee.pendingInterest} strong />
          </dl>
          {fee.creditApplied > 0 ? (
            <p className="mt-1 text-xs text-mint-ink">Incluye saldo a favor aplicado: {formatCOP(fee.creditApplied)}</p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
