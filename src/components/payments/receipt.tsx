import type { ReactNode } from "react";

import { BrandLogo } from "@/components/brand/brand-logo";
import { brand, formatAddress, formatPhone } from "@/config/brand";
import { FEE_CONCEPT_LABELS } from "@/config/fees";
import { paymentMethodLabel } from "@/config/payments";
import { formatDateTime, formatDateTimeRange, formatPeriodDay } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import { formatNit } from "@/lib/nit";
import { cn } from "@/lib/utils";
import type { ReceiptData } from "@/server/payments/records";

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-semibold wrap-anywhere">{children}</dd>
    </div>
  );
}

/**
 * En el celular cada fila de la tabla de imputación se apila como tarjeta: el
 * rótulo de cada importe sale de `data-label` (la cabecera queda solo para lectores de pantalla).
 */
const AMOUNT_CELL =
  "py-2 text-right max-sm:flex max-sm:justify-between max-sm:gap-3 max-sm:py-0.5 max-sm:before:font-normal max-sm:before:text-muted-foreground max-sm:before:content-[attr(data-label)]";
const CONCEPT_CELL = "py-2 max-sm:block max-sm:pb-1 max-sm:font-medium";
const STACKED_ROW = "border-b max-sm:block max-sm:py-2";

/**
 * Comprobante de pago imprimible. Los datos legales y el logo salen de la
 * configuración de marca. Sin cédula ni nombre del residente.
 */
export function Receipt({ receipt }: { receipt: ReceiptData }) {
  const interest = receipt.allocations.reduce((t, a) => t + a.interest, 0);
  const capital = receipt.allocations.reduce((t, a) => t + a.capital, 0);
  return (
    <article
      className="receipt mx-auto max-w-2xl rounded-2xl border bg-card p-4 text-sm sm:p-6 md:p-10"
      aria-label={`Comprobante de pago n.º ${receipt.number}`}
      data-testid="receipt"
    >
      <header className="flex flex-wrap items-start justify-between gap-4 border-b pb-6">
        <div>
          <BrandLogo variant="compact" className="w-16" />
          <p className="mt-3 font-extrabold">{brand.legalName}</p>
          <p className="text-xs" data-testid="receipt-nit">
            NIT {formatNit(brand.nit)}
          </p>
          <p className="text-xs text-muted-foreground" data-testid="receipt-contact">
            {formatAddress(brand.contact.address)}
            <br />
            Tel. {formatPhone(brand.contact.phone)}
          </p>
          <p className="text-xs text-muted-foreground">{brand.slogan}</p>
        </div>
        <div className="text-right">
          <h1 className="text-lg font-extrabold">Comprobante de pago</h1>
          <p className="text-2xl font-extrabold text-primary" data-testid="receipt-number">
            N.º {receipt.number}
          </p>
          {receipt.status === "reversed" ? (
            <p className="mt-1 font-semibold text-destructive" data-testid="receipt-reversed">
              ANULADO{receipt.reversalReason ? `: ${receipt.reversalReason}` : ""}
            </p>
          ) : null}
        </div>
      </header>

      <dl className="grid grid-cols-1 gap-x-6 gap-y-4 border-b py-6 min-[400px]:grid-cols-2">
        <Field label="Fecha y hora del pago (hora de Colombia)">{formatDateTime(receipt.paidAt)}</Field>
        <Field label="Emitido">{formatDateTime(receipt.issuedAt)}</Field>
        <Field label="Proyecto">
          {receipt.projectName}
          <span className="block text-xs font-normal text-muted-foreground">NIT {receipt.projectNit}</span>
        </Field>
        <Field label="Manzana y lote">
          Manzana {receipt.blockNumber} · Lote {receipt.lotNumber}
        </Field>
        <Field label="Medio de pago">{paymentMethodLabel(receipt.paymentMethod)}</Field>
        <Field label="Referencia de la transacción">{receipt.transactionId}</Field>
        <Field label="Referencia del pago">{receipt.reference}</Field>
        <Field label="Valor pagado">
          <span className="text-lg" data-testid="receipt-amount">
            {formatCOP(receipt.amount)}
          </span>
        </Field>
      </dl>

      <section className="py-6" aria-label="Imputación del pago">
        <h2 className="mb-3 font-semibold">Imputación del pago</h2>
        <table className="w-full text-left max-sm:block">
          <thead className="text-xs text-muted-foreground max-sm:sr-only">
            <tr className="border-b">
              <th className="py-2 font-medium">Concepto</th>
              <th className="py-2 text-right font-medium">Intereses de mora</th>
              <th className="py-2 text-right font-medium">Capital</th>
              <th className="py-2 text-right font-medium">Total</th>
            </tr>
          </thead>
          <tbody className="tabular-nums max-sm:block">
            {receipt.allocations.map((a) => (
              <tr key={a.feeId} className={STACKED_ROW}>
                <td className={CONCEPT_CELL}>
                  {FEE_CONCEPT_LABELS[a.kind]} · {formatPeriodDay(a.period).toLowerCase()}
                </td>
                <td className={AMOUNT_CELL} data-label="Intereses de mora">
                  {formatCOP(a.interest)}
                </td>
                <td className={AMOUNT_CELL} data-label="Capital">
                  {formatCOP(a.capital)}
                </td>
                <td className={AMOUNT_CELL} data-label="Total">
                  {formatCOP(a.interest + a.capital)}
                </td>
              </tr>
            ))}
            {receipt.reservation ? (
              <tr className={STACKED_ROW} data-testid="receipt-reservation">
                <td className={CONCEPT_CELL}>
                  Reserva · {receipt.reservation.zoneName}
                  <span className="block text-xs font-normal text-muted-foreground">
                    {formatDateTimeRange(receipt.reservation.start, receipt.reservation.end)}
                  </span>
                </td>
                <td className={cn(AMOUNT_CELL, "max-sm:hidden")}>—</td>
                <td className={cn(AMOUNT_CELL, "max-sm:hidden")}>—</td>
                <td className={AMOUNT_CELL} data-label="Total">
                  {formatCOP(receipt.reservation.amount)}
                </td>
              </tr>
            ) : null}
            {receipt.credit > 0 ? (
              <tr className={STACKED_ROW}>
                <td className={CONCEPT_CELL}>Saldo a favor generado</td>
                <td className={cn(AMOUNT_CELL, "max-sm:hidden")}>—</td>
                <td className={cn(AMOUNT_CELL, "max-sm:hidden")}>—</td>
                <td className={AMOUNT_CELL} data-label="Total">
                  {formatCOP(receipt.credit)}
                </td>
              </tr>
            ) : null}
          </tbody>
          <tfoot className="font-semibold tabular-nums max-sm:block">
            <tr className="max-sm:block max-sm:pt-2">
              <td className={cn(CONCEPT_CELL, "pt-3")}>Total</td>
              <td className={cn(AMOUNT_CELL, "pt-3")} data-label="Intereses de mora">
                {formatCOP(interest)}
              </td>
              <td className={cn(AMOUNT_CELL, "pt-3")} data-label="Capital">
                {formatCOP(capital)}
              </td>
              <td className={cn(AMOUNT_CELL, "pt-3")} data-label="Total">
                {formatCOP(receipt.amount)}
              </td>
            </tr>
          </tfoot>
        </table>
        {receipt.credit > 0 ? (
          <p className="mt-3 text-xs text-muted-foreground">
            Saldo a favor del lote. La administración decidirá si lo aplica a tu próxima cuota o te lo devuelve.
          </p>
        ) : null}
      </section>

      <footer className="border-t pt-4 text-center text-xs text-muted-foreground">
        Pago recibido por {brand.legalName} para {receipt.projectName}. Comprobante generado electrónicamente.
      </footer>
    </article>
  );
}
