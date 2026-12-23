"use client";

import { useId, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { Ban, HandCoins, Undo2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { formatDay } from "@/lib/dates";
import { feeLabel } from "@/lib/fee-label";
import { formatCOP } from "@/lib/money";
import type { CreditApplicationPreview } from "@/server/lot-credits";

import {
  applyCreditAction,
  cancelCreditMovementAction,
  previewCreditApplicationAction,
  refundCreditAction,
} from "./actions";

type FormError = { message: string; fields: Record<string, string> } | null;

const thousands = (amount: number) => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 }).format(amount);

/**
 * Aplicar un saldo a favor a las cuotas, en dos pasos: el valor (todo o parte
 * de lo disponible) y la vista previa de cuánto baja cada cuota. Nada se
 * registra hasta confirmar; si lo que se debe cambió entre tanto, no se aplica.
 */
export function ApplyCreditDialog({
  projectId,
  lotId,
  creditId,
  available,
}: {
  projectId: string;
  lotId: string;
  creditId: string;
  available: number;
}) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(thousands(available));
  const [preview, setPreview] = useState<CreditApplicationPreview | null>(null);
  const [error, setError] = useState<FormError>(null);
  const [pending, startTransition] = useTransition();

  function reset(next: boolean) {
    setOpen(next);
    setError(null);
    setPreview(null);
    if (!next) setAmount(thousands(available));
  }

  function handlePreview(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const value = String(new FormData(e.currentTarget).get("amount") ?? "");
    setAmount(value);
    setError(null);
    startTransition(async () => {
      const result = await previewCreditApplicationAction(projectId, { lotId, creditId, amount: value });
      if (result.ok) setPreview(result.data);
      else setError({ message: result.error, fields: result.fields ?? {} });
    });
  }

  function handleConfirm(confirmed: CreditApplicationPreview) {
    setError(null);
    startTransition(async () => {
      const result = await applyCreditAction(projectId, {
        lotId,
        creditId,
        amount,
        expected: confirmed.lines.map((l) => ({ feeId: l.feeId, interest: l.interest, capital: l.capital })),
      });
      if (result.ok) reset(false);
      else {
        setPreview(null);
        setError({ message: result.error, fields: result.fields ?? {} });
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogTrigger asChild>
        <Button size="sm">
          <HandCoins /> Aplicar a cuotas
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Aplicar a cuotas</DialogTitle>
        <DialogDescription>
          Se aplica primero a la mora y luego al capital, de la cuota más antigua a la más nueva, entre las que se deben
          hoy y la siguiente ya generada. Cuenta como pagado desde hoy. Lo que no se aplique sigue disponible.
        </DialogDescription>

        {preview === null ? (
          <form onSubmit={handlePreview} className="mt-5 flex flex-col gap-4" noValidate autoComplete="off">
            <Field
              label="Valor a aplicar (pesos)"
              name="amount"
              defaultValue={amount}
              inputMode="numeric"
              error={error?.fields.amount}
              hint={`Disponible: ${formatCOP(available)}. Puedes aplicar todo o una parte.`}
            />
            <GeneralError error={error} />
            <Actions pending={pending} label="Ver cómo quedan las cuotas" pendingLabel="Calculando…" />
          </form>
        ) : (
          <div className="mt-5 flex flex-col gap-4">
            <ul className="divide-y rounded-xl border text-sm" data-testid="credit-application-preview" aria-label="Cómo quedan las cuotas">
              {preview.lines.map((line) => (
                <li key={line.feeId} className="flex flex-col gap-1 p-3">
                  <div className="flex justify-between gap-3">
                    <span className="font-medium">{feeLabel(line)}</span>
                    <span className="tabular-nums">
                      {formatCOP(line.owedBefore)} → <strong>{formatCOP(line.owedAfter)}</strong>
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Vence {formatDay(line.dueDate)} · Mora {formatCOP(line.interest)} · Capital {formatCOP(line.capital)}
                  </p>
                </li>
              ))}
            </ul>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-muted-foreground">Se aplica</dt>
              <dd className="text-right font-semibold">{formatCOP(preview.applied)}</dd>
              <dt className="text-muted-foreground">Sigue disponible</dt>
              <dd className="text-right font-semibold">{formatCOP(preview.remaining)}</dd>
            </dl>
            {preview.applied < preview.requested ? (
              <p className="text-xs text-muted-foreground">
                Las cuotas deben menos que lo pedido: solo se aplican {formatCOP(preview.applied)}.
              </p>
            ) : null}
            <GeneralError error={error} />
            <div className="mt-2 flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setPreview(null)} disabled={pending}>
                Volver
              </Button>
              <Button type="button" onClick={() => handleConfirm(preview)} disabled={pending}>
                {pending ? "Aplicando…" : "Confirmar aplicación"}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

const REFUND_METHOD_OPTIONS = [
  { value: "bank_transfer", label: "Transferencia bancaria" },
  { value: "other", label: "Otro" },
] as const;

/**
 * Registrar una devolución que ya se hizo por fuera de Kopro: no mueve dinero
 * ni guarda números de cuenta. Si lo disponible cambió, no se registra.
 */
export function RefundCreditDialog({
  projectId,
  lotId,
  creditId,
  available,
  today,
}: {
  projectId: string;
  lotId: string;
  creditId: string;
  available: number;
  today: string;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<FormError>(null);
  const [pending, startTransition] = useTransition();

  function reset(next: boolean) {
    setOpen(next);
    setError(null);
  }

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.currentTarget));
    setError(null);
    startTransition(async () => {
      const result = await refundCreditAction(projectId, { ...data, lotId, creditId, expectedAvailable: available });
      if (result.ok) reset(false);
      else setError({ message: result.error, fields: result.fields ?? {} });
    });
  }

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <Undo2 /> Registrar devolución
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Registrar devolución</DialogTitle>
        <DialogDescription>
          Anota una devolución que ya se hizo por fuera de Kopro. No se guardan números de cuenta. Disponible:{" "}
          {formatCOP(available)}.
        </DialogDescription>
        <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-4" noValidate autoComplete="off">
          <Field
            label="Valor devuelto (pesos)"
            name="amount"
            defaultValue={thousands(available)}
            inputMode="numeric"
            error={error?.fields.amount}
          />
          <Field label="Fecha de la devolución" name="refundedOn" type="date" max={today} defaultValue={today} error={error?.fields.refundedOn} />
          <SelectField label="Medio" name="method" error={error?.fields.method}>
            {REFUND_METHOD_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </SelectField>
          <Field
            label="Referencia"
            name="reference"
            maxLength={100}
            error={error?.fields.reference}
            hint="Por ejemplo, el número del comprobante de la transferencia."
          />
          <Field label="Nota (opcional)" name="note" maxLength={300} error={error?.fields.note} />
          <GeneralError error={error} />
          <Actions pending={pending} label="Registrar devolución" pendingLabel="Registrando…" />
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Anular una aplicación o una devolución, una sola vez y con motivo. */
export function CancelMovementDialog({
  projectId,
  lotId,
  movementId,
  description,
}: {
  projectId: string;
  lotId: string;
  movementId: string;
  description: string;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<FormError>(null);
  const [pending, startTransition] = useTransition();

  function reset(next: boolean) {
    setOpen(next);
    setError(null);
  }

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const reason = String(new FormData(e.currentTarget).get("reason") ?? "");
    setError(null);
    startTransition(async () => {
      const result = await cancelCreditMovementAction(projectId, { lotId, movementId, reason });
      if (result.ok) reset(false);
      else setError({ message: result.error, fields: result.fields ?? {} });
    });
  }

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogTrigger asChild>
        <Button size="sm" variant="ghost">
          <Ban /> Anular
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Anular movimiento</DialogTitle>
        <DialogDescription>
          {description} El importe vuelve a estar disponible y, si se había aplicado, la cuota vuelve a deberlo. Solo se
          puede anular una vez.
        </DialogDescription>
        <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-4" noValidate autoComplete="off">
          <Field label="Motivo" name="reason" maxLength={300} error={error?.fields.reason} hint="Obligatorio, máximo 300 caracteres." />
          <GeneralError error={error} />
          <Actions pending={pending} label="Anular" pendingLabel="Anulando…" />
        </form>
      </DialogContent>
    </Dialog>
  );
}

function GeneralError({ error }: { error: FormError }) {
  return error && Object.keys(error.fields).length === 0 ? (
    <p role="alert" className="text-sm text-destructive">
      {error.message}
    </p>
  ) : null;
}

function Actions({ pending, label, pendingLabel }: { pending: boolean; label: string; pendingLabel: string }) {
  return (
    <div className="mt-2 flex justify-end gap-2">
      <DialogClose asChild>
        <Button type="button" variant="ghost">
          Cancelar
        </Button>
      </DialogClose>
      <Button type="submit" disabled={pending}>
        {pending ? pendingLabel : label}
      </Button>
    </div>
  );
}

function described(id: string, hint?: string, error?: string) {
  return [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;
}

function FieldMessages({ id, hint, error }: { id: string; hint?: string; error?: string }) {
  return (
    <>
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
    </>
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
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input {...props} id={id} name={name} aria-invalid={error ? true : undefined} aria-describedby={described(id, hint, error)} />
      <FieldMessages id={id} hint={hint} error={error} />
    </div>
  );
}

function SelectField({ label, name, error, children }: { label: string; name: string; error?: string; children: ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <NativeSelect id={id} name={name} aria-invalid={error ? true : undefined} aria-describedby={described(id, undefined, error)}>
        {children}
      </NativeSelect>
      <FieldMessages id={id} error={error} />
    </div>
  );
}
