"use client";

import { useId, useState, useTransition, type FormEvent } from "react";
import { PiggyBank, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatCOP } from "@/lib/money";
import type { AdjustmentPreview } from "@/server/adjustments";

import { previewAdjustmentAction, recordAdjustmentAction } from "./actions";

type Values = { amount: string; reason: string };
const EMPTY: Values = { amount: "", reason: "" };

/**
 * Ajuste manual en dos pasos: valor y motivo, y luego el aviso de confirmación
 * con el capital nuevo y el saldo a favor que generaría (capital y mora). Nada
 * se registra hasta confirmar; si el saldo a favor cambió entre tanto, no se registra.
 */
export function AdjustmentForm({ projectId, feeId, lotId }: { projectId: string; feeId: string; lotId: string }) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Values>(EMPTY);
  const [preview, setPreview] = useState<AdjustmentPreview | null>(null);
  const [error, setError] = useState<{ message: string; fields: Record<string, string> } | null>(null);
  const [pending, startTransition] = useTransition();

  function reset(next: boolean) {
    setOpen(next);
    setError(null);
    setPreview(null);
    if (!next) setValues(EMPTY);
  }

  function handlePreview(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.currentTarget)) as Values;
    setValues(data);
    setError(null);
    startTransition(async () => {
      const result = await previewAdjustmentAction(projectId, { ...data, feeId, lotId });
      if (result.ok) setPreview(result.data);
      else setError({ message: result.error, fields: result.fields ?? {} });
    });
  }

  function handleConfirm(confirmed: AdjustmentPreview) {
    setError(null);
    startTransition(async () => {
      const result = await recordAdjustmentAction(projectId, { ...values, feeId, lotId, expectedCredit: confirmed.credit });
      if (result.ok) reset(false);
      else {
        // Lo que cambió (p. ej. llegó un pago) se revisa de nuevo desde el formulario.
        setPreview(null);
        setError({ message: result.error, fields: result.fields ?? {} });
      }
    });
  }

  const generalError =
    error && Object.keys(error.fields).length === 0 ? (
      <p role="alert" className="text-sm text-destructive">
        {error.message}
      </p>
    ) : null;

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogTrigger asChild>
        <Button>
          <Plus /> Registrar ajuste
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Registrar ajuste</DialogTitle>
        <DialogDescription>
          Corrige el valor de la cuota desde su origen: el saldo y la mora se recalculan. Si el capital o la mora ya
          pagados quedan por encima de lo recalculado, lo que sobra pasa a saldo a favor del lote. El ajuste no se edita
          ni se borra; para corregirlo, registra otro.
        </DialogDescription>

        {preview === null ? (
          <form onSubmit={handlePreview} className="mt-5 flex flex-col gap-4" noValidate autoComplete="off">
            <Field
              label="Valor del ajuste (pesos)"
              name="amount"
              defaultValue={values.amount}
              inputMode="numeric"
              error={error?.fields.amount}
              hint="Positivo aumenta la deuda; negativo la disminuye (p. ej. -48.000). Lo máximo que se puede disminuir es todo el capital de la cuota."
            />
            <Field
              label="Motivo"
              name="reason"
              defaultValue={values.reason}
              maxLength={300}
              error={error?.fields.reason}
              hint="Obligatorio, máximo 300 caracteres."
            />
            {generalError}
            <div className="mt-2 flex justify-end gap-2">
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  Cancelar
                </Button>
              </DialogClose>
              <Button type="submit" disabled={pending}>
                {pending ? "Calculando…" : "Revisar ajuste"}
              </Button>
            </div>
          </form>
        ) : (
          <div className="mt-5 flex flex-col gap-4">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm" data-testid="adjustment-preview">
              <dt className="text-muted-foreground">Capital de la cuota</dt>
              <dd className="text-right font-semibold">
                {formatCOP(preview.capitalBefore)} → {formatCOP(preview.capitalAfter)}
              </dd>
              <dt className="text-muted-foreground">Motivo</dt>
              <dd className="text-right break-words">{values.reason}</dd>
            </dl>
            {preview.credit > 0 ? (
              <div className="rounded-xl bg-mint p-4 text-sm" data-testid="adjustment-preview-credit">
                <p className="flex items-center gap-2 font-semibold text-mint-ink">
                  <PiggyBank className="size-4" aria-hidden /> Genera un saldo a favor de {formatCOP(preview.credit)}
                </p>
                <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                  <dt>Capital pagado de más</dt>
                  <dd className="text-right font-semibold">{formatCOP(preview.creditCapital)}</dd>
                  <dt>Mora pagada de más</dt>
                  <dd className="text-right font-semibold">{formatCOP(preview.creditInterest)}</dd>
                </dl>
                <p className="mt-2 text-xs">No se aplica solo: queda disponible en el lote hasta que decidas aplicarlo a sus cuotas o devolverlo.</p>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground" data-testid="adjustment-preview-credit">
                Este ajuste no genera saldo a favor.
              </p>
            )}
            {generalError}
            <div className="mt-2 flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setPreview(null)} disabled={pending}>
                Volver
              </Button>
              <Button type="button" onClick={() => handleConfirm(preview)} disabled={pending}>
                {pending ? "Registrando…" : "Confirmar ajuste"}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Field({
  label,
  name,
  hint,
  error,
  ...props
}: { label: string; name: string; hint?: string; error?: string } & Omit<React.ComponentProps<"input">, "name" | "id">) {
  const id = useId();
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input {...props} id={id} name={name} aria-invalid={error ? true : undefined} aria-describedby={describedBy} />
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
