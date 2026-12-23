"use client";

import { useId, useState, useTransition, type FormEvent } from "react";
import { AlertTriangle, CheckCircle2, Pencil } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatPeriodDay } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import type { FeeGroupRow, FeeMonthEditPreview } from "@/server/fees";

import { editFeeMonthAction, previewFeeMonthEditAction } from "./actions";

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("es-CO")} ${n === 1 ? one : many}`;

type Step =
  | { name: "form" }
  | { name: "preview"; amount: string; preview: FeeMonthEditPreview }
  | { name: "done"; preview: FeeMonthEditPreview; adjusted: number };

/**
 * Cambiar el monto de la cuota ordinaria de un mes (en curso o futuro): primero
 * el monto, luego un resumen (anterior y nuevo, lotes afectados y cuántos ya
 * pagaron) y al confirmar se crea un ajuste por lote con la diferencia.
 */
export function EditFeeMonth({ projectId, group }: { projectId: string; group: FeeGroupRow }) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>({ name: "form" });
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const id = useId();
  const month = formatPeriodDay(group.period);

  function reset(next: boolean) {
    setOpen(next);
    setError(null);
    setStep({ name: "form" });
  }

  function handlePreview(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const amount = String(new FormData(e.currentTarget).get("amount") ?? "");
    setError(null);
    startTransition(async () => {
      const result = await previewFeeMonthEditAction(projectId, { period: group.period, amount });
      if (result.ok) setStep({ name: "preview", amount, preview: result.data });
      else setError(result.error);
    });
  }

  function handleConfirm(amount: string, preview: FeeMonthEditPreview) {
    setError(null);
    startTransition(async () => {
      const result = await editFeeMonthAction(projectId, { period: group.period, amount, expectedLots: preview.lots });
      if (result.ok) setStep({ name: "done", preview, adjusted: result.data.adjusted });
      else setError(result.error);
    });
  }

  const errorMessage = error ? (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  ) : null;

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm" aria-label={`Editar monto de ${month}`}>
          <Pencil aria-hidden /> Editar monto
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Editar monto de {month}</DialogTitle>
        <DialogDescription>
          Las cuotas de los lotes no se modifican: a cada lote se le registra un ajuste con la diferencia. Los lotes que
          se asignen después reciben el monto nuevo.
        </DialogDescription>

        {step.name === "form" ? (
          <form onSubmit={handlePreview} className="mt-5 flex flex-col gap-4" noValidate autoComplete="off">
            <p className="text-sm">
              Monto actual: <span className="font-semibold">{formatCOP(group.amount)}</span>
            </p>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${id}-amount`}>Monto nuevo por lote (pesos)</Label>
              <Input
                id={`${id}-amount`}
                name="amount"
                inputMode="numeric"
                placeholder="p. ej. 400.000"
                aria-invalid={error ? true : undefined}
              />
            </div>
            {errorMessage}
            <div className="mt-2 flex justify-end gap-2">
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  Cancelar
                </Button>
              </DialogClose>
              <Button type="submit" disabled={pending}>
                {pending ? "Calculando…" : "Revisar el cambio"}
              </Button>
            </div>
          </form>
        ) : null}

        {step.name === "preview" ? (
          <div className="mt-5 flex flex-col gap-4">
            <Summary preview={step.preview} />
            {step.preview.paidLots === null ? (
              <p className="flex gap-2 rounded-xl bg-butter p-3 text-sm text-butter-ink">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                No se pudo calcular cuántos lotes ya pagaron: falta un parámetro de mora (IBC o tasa).
              </p>
            ) : step.preview.paidLots > 0 ? (
              <p className="flex gap-2 rounded-xl bg-butter p-3 text-sm text-butter-ink" data-testid="paid-warning">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                {plural(step.preview.paidLots, "lote ya pagó", "lotes ya pagaron")} esta cuota.{" "}
                {step.preview.newAmount > step.preview.previousAmount
                  ? "El ajuste les deja saldo pendiente por la diferencia."
                  : "El ajuste les deja saldo a favor: no se aplica solo; decide en cada lote si lo aplicas a sus cuotas o lo devuelves."}
              </p>
            ) : null}
            {errorMessage}
            <div className="mt-2 flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setStep({ name: "form" })} disabled={pending}>
                Volver
              </Button>
              <Button type="button" onClick={() => handleConfirm(step.amount, step.preview)} disabled={pending}>
                {pending ? "Guardando…" : "Guardar el cambio"}
              </Button>
            </div>
          </div>
        ) : null}

        {step.name === "done" ? (
          <div className="mt-5 flex flex-col gap-4" role="status">
            <p className="flex gap-2 text-sm">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
              <span>
                La cuota de {month} quedó en {formatCOP(step.preview.newAmount)}. Se registró un ajuste a{" "}
                {plural(step.adjusted, "lote", "lotes")}.
              </span>
            </p>
            <div className="flex justify-end">
              <DialogClose asChild>
                <Button type="button">Listo</Button>
              </DialogClose>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function Summary({ preview }: { preview: FeeMonthEditPreview }) {
  const sign = (n: number) => (n > 0 ? `+${formatCOP(n)}` : formatCOP(n));
  const rows: [string, string][] = [
    ["Monto anterior", formatCOP(preview.previousAmount)],
    ["Monto nuevo", formatCOP(preview.newAmount)],
    ["Lotes afectados", plural(preview.lots, "lote", "lotes")],
    ["Ya pagaron esta cuota", preview.paidLots === null ? "No disponible" : plural(preview.paidLots, "lote", "lotes")],
    ["Total de los ajustes", sign(preview.totalDifference)],
  ];
  if (preview.credit > 0) rows.push(["Saldo a favor que se genera", formatCOP(preview.credit)]);
  return (
    <dl className="divide-y rounded-xl border text-sm" data-testid="fee-month-edit-preview">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-center justify-between gap-3 px-4 py-2.5">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="text-right font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
