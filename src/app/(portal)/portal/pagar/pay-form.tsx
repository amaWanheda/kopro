"use client";

import { Info, Loader2, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatCOP } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { FeeKind } from "@/config/fees";
import type { PaymentIntentInput } from "@/lib/validation/payment";
import { allocatePayment, type AllocationItem } from "@/server/payments/allocation";

import { startCheckoutAction } from "./actions";
import { feeLabel } from "@/lib/fee-label";

type Checkout = { action: string; fields: { name: string; value: string }[] };

/** `50.000` o `50000` → 50000; cualquier otra cosa, null. */
function parsePesos(text: string): number | null {
  const v = text.trim();
  if (!/^(\d{1,3}(\.\d{3})+|\d+)$/.test(v)) return null;
  const n = Number(v.replaceAll(".", ""));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Cómo se aplicaría el monto, con la misma función del servidor. Solo para mostrar. */
function preview(amount: number | null, total: number, fees: AllocationItem[]) {
  if (amount === null || amount <= 0 || amount > total) return null;
  return allocatePayment(amount, fees).lines.filter((l) => l.interestPaid + l.capitalPaid > 0);
}

/**
 * Pide al servidor el checkout firmado y, al tenerlo, envía el formulario a
 * Wompi (GET, como en su documentación). El monto lo decide el servidor.
 */
function useWompiCheckout() {
  const [error, setError] = useState<string | null>(null);
  const [checkout, setCheckout] = useState<Checkout | null>(null);
  const [pending, startTransition] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (checkout) formRef.current?.submit();
  }, [checkout]);

  function start(input: PaymentIntentInput) {
    setError(null);
    startTransition(async () => {
      const result = await startCheckoutAction(input);
      if (result.ok) setCheckout(result.data);
      else setError(result.error);
    });
  }

  const redirect = checkout ? (
    <form ref={formRef} action={checkout.action} method="GET" hidden>
      {checkout.fields.map((f) => (
        <input key={f.name} type="hidden" name={f.name} value={f.value} />
      ))}
    </form>
  ) : null;

  return { start, error, setError, busy: pending || checkout !== null, redirect };
}

function PayButton({ busy, onClick, error }: { busy: boolean; onClick: () => void; error: string | null }) {
  return (
    <div className="mt-6 flex flex-col gap-3">
      <Button size="lg" className="w-full" onClick={onClick} disabled={busy} aria-busy={busy || undefined}>
        {busy ? <Loader2 className="animate-spin" /> : null}
        {busy ? "Abriendo Wompi…" : "Pagar con Wompi"}
      </Button>
      {error ? (
        <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
          <Info className="mt-0.5 size-4 shrink-0" />
          {error}
        </p>
      ) : null}
      <p className="flex items-center justify-center gap-1.5 text-center text-xs text-muted-foreground">
        <ShieldCheck className="size-3.5 shrink-0 text-mint-ink" /> Pagarás en Wompi con PSE u otro medio. No
        guardamos los datos de tu cuenta.
      </p>
    </div>
  );
}

/**
 * Pagar por adelantado la siguiente cuota ya generada (solo cuando no hay
 * cuotas visibles pendientes). El servidor comprueba que sea la siguiente en
 * orden y cobra su valor, sin mora.
 */
export function AdvancePayForm({
  fee,
}: {
  fee: { feeId: string; period: string; kind: FeeKind; amount: number; note?: string };
}) {
  const { start, error, busy, redirect } = useWompiCheckout();
  return (
    <>
      <Card className="mt-4">
        <CardHeader>
          <CardTitle>Pagar por adelantado</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex items-start justify-between gap-4 rounded-xl border p-4">
            <div className="min-w-0">
              <p className="font-medium">{feeLabel(fee)}</p>
              {fee.note ? (
                <p className="mt-1 text-sm break-words whitespace-pre-line text-muted-foreground" data-testid="advance-note">
                  Nota: {fee.note}
                </p>
              ) : null}
            </div>
            <p className="shrink-0 text-lg font-semibold" data-testid="advance-amount">
              {formatCOP(fee.amount)}
            </p>
          </div>
          <p className="flex items-start gap-2 text-xs text-muted-foreground">
            <Info className="mt-0.5 size-3.5 shrink-0" />
            Puedes adelantar una cuota a la vez, en orden. Al pagarla, te ofreceremos la siguiente.
          </p>
        </CardContent>
      </Card>
      <PayButton busy={busy} error={error} onClick={() => start({ mode: "advance", feeId: fee.feeId })} />
      {redirect}
    </>
  );
}

/**
 * Pagar el total o abonar un valor, con el resumen de lo que cubre antes de
 * ir a Wompi. Aquí solo se muestra: el servidor recalcula el saldo, valida el
 * abono y decide la imputación.
 */
export function PayForm({
  total,
  minPartialPayment,
  fees,
}: {
  total: number;
  minPartialPayment: number | null;
  fees: AllocationItem[];
}) {
  const allowPartial = minPartialPayment !== null && total > minPartialPayment;
  const [mode, setMode] = useState<"total" | "partial">("total");
  const [partialText, setPartialText] = useState("");
  const { start, error, setError, busy, redirect } = useWompiCheckout();

  const partial = parsePesos(partialText);
  const amount = mode === "total" ? total : partial;
  const covered = preview(amount, total, fees);

  function pay() {
    if (mode === "partial" && partial === null) {
      setError("Escribe el valor del abono en pesos, sin decimales.");
      return;
    }
    start(mode === "total" || partial === null ? { mode: "total" } : { mode: "partial", amount: partial });
  }

  const option = (value: "total" | "partial", title: string, hint: string) => (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-3 rounded-xl border p-4",
        mode === value && "border-2 border-primary bg-secondary/50",
      )}
    >
      <input
        type="radio"
        name="mode"
        value={value}
        checked={mode === value}
        disabled={busy}
        onChange={() => setMode(value)}
        className="mt-1 size-4 shrink-0 accent-primary"
      />
      <span>
        <span className="block font-semibold">{title}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
    </label>
  );

  return (
    <>
      <Card className="mt-4">
        <CardHeader>
          <CardTitle>¿Cuánto vas a pagar?</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {option("total", `Pagar el total · ${formatCOP(total)}`, "Quedas al día.")}
          {allowPartial
            ? option("partial", "Abonar otro valor", `Mínimo ${formatCOP(minPartialPayment)}.`)
            : null}
          {mode === "partial" ? (
            <div className="flex flex-col gap-2">
              <Label htmlFor="partial-amount">Valor del abono</Label>
              <Input
                id="partial-amount"
                inputMode="numeric"
                autoComplete="off"
                placeholder="50.000"
                value={partialText}
                disabled={busy}
                aria-invalid={error ? true : undefined}
                onChange={(e) => setPartialText(e.target.value)}
              />
            </div>
          ) : null}
          <p className="flex items-start gap-2 text-xs text-muted-foreground">
            <Info className="mt-0.5 size-3.5 shrink-0" />
            Lo que pagues cubre primero los intereses de todas tus cuotas vencidas y, con lo que sobre, el capital, empezando por la cuota más antigua.
          </p>
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardHeader>
          <CardTitle>Resumen de tu pago</CardTitle>
        </CardHeader>
        <CardContent>
          {covered && amount !== null ? (
            <>
              <ul className="divide-y" aria-label="Cuotas que cubre tu pago">
                {covered.map((line) => {
                  const left = line.interestRemaining + line.capitalRemaining;
                  return (
                    <li key={line.feeId} className="flex items-start justify-between gap-4 py-3">
                      <div className="min-w-0">
                        <p className="text-sm font-medium">{feeLabel(line)}</p>
                        <p className="text-xs text-muted-foreground">
                          Intereses {formatCOP(line.interestPaid)} · Capital {formatCOP(line.capitalPaid)}
                        </p>
                        {left > 0 ? (
                          <p className="text-xs text-butter-ink">Quedan {formatCOP(left)} de esta cuota.</p>
                        ) : null}
                      </div>
                      <p className="shrink-0 text-sm font-semibold">
                        {formatCOP(line.interestPaid + line.capitalPaid)}
                      </p>
                    </li>
                  );
                })}
              </ul>
              <div className="mt-2 flex items-center justify-between rounded-xl bg-mint px-4 py-3">
                <span className="font-semibold text-mint-ink">Total a pagar</span>
                <span className="text-xl font-semibold" data-testid="summary-total">
                  {formatCOP(amount)}
                </span>
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              Escribe un valor entre {formatCOP(minPartialPayment ?? total)} y {formatCOP(total)} para ver qué cuotas cubre.
            </p>
          )}
        </CardContent>
      </Card>

      <PayButton busy={busy} error={error} onClick={pay} />
      {redirect}
    </>
  );
}
