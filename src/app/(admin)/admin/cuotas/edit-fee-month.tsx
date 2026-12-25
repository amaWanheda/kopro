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
import { Textarea } from "@/components/ui/textarea";
import { EXTRAORDINARY_NOTE_HINT, EXTRAORDINARY_NOTE_MAX } from "@/config/fees";
import { formatPeriodDay } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import type { ExtraordinaryFeeEditPreview, FeeGroupRow, FeeMonthEditPreview } from "@/server/fees";

import {
  editExtraordinaryFeeAction,
  editFeeMonthAction,
  previewExtraordinaryFeeEditAction,
  previewFeeMonthEditAction,
} from "./actions";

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
            <PaidWarning preview={step.preview} />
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

/** Aviso de los lotes que ya pagaron la cuota: el ajuste les deja saldo pendiente o saldo a favor. */
function PaidWarning({ preview }: { preview: FeeMonthEditPreview | ExtraordinaryFeeEditPreview }) {
  if (preview.newAmount === preview.previousAmount) return null;
  if (preview.paidLots === null) {
    return (
      <p className="flex gap-2 rounded-xl bg-butter p-3 text-sm text-butter-ink">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
        No se pudo calcular cuántos lotes ya pagaron: falta un parámetro de mora (IBC o tasa).
      </p>
    );
  }
  if (preview.paidLots === 0) return null;
  return (
    <p className="flex gap-2 rounded-xl bg-butter p-3 text-sm text-butter-ink" data-testid="paid-warning">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      {plural(preview.paidLots, "lote ya pagó", "lotes ya pagaron")} esta cuota.{" "}
      {preview.newAmount > preview.previousAmount
        ? "El ajuste les deja saldo pendiente por la diferencia."
        : "El ajuste les deja saldo a favor: no se aplica solo; decide en cada lote si lo aplicas a sus cuotas o lo devuelves."}
    </p>
  );
}

type ExtraStep =
  | { name: "form" }
  | { name: "preview"; amount: string; note: string; preview: ExtraordinaryFeeEditPreview }
  | { name: "done"; preview: ExtraordinaryFeeEditPreview; adjusted: number };

/**
 * Corregir una cuota extraordinaria (del mes en curso o futura): su valor, su
 * nota o los dos, con las mismas reglas que la ordinaria. Primero los datos,
 * luego un resumen y al confirmar, si cambió el valor, un ajuste por lote con la
 * diferencia. Si solo cambia la nota, no hay ajustes.
 */
export function EditExtraordinaryFee({ projectId, group }: { projectId: string; group: FeeGroupRow }) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<ExtraStep>({ name: "form" });
  const [values, setValues] = useState({ amount: formatCOP(group.amount).replace("$", ""), note: group.note ?? "" });
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const id = useId();
  const month = formatPeriodDay(group.period);
  const definitionId = group.definitionId ?? "";

  function reset(next: boolean) {
    setOpen(next);
    setError(null);
    setStep({ name: "form" });
    if (next) setValues({ amount: formatCOP(group.amount).replace("$", ""), note: group.note ?? "" });
  }

  function handlePreview(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const amount = String(form.get("amount") ?? "");
    const note = String(form.get("note") ?? "");
    setValues({ amount, note });
    setError(null);
    startTransition(async () => {
      const result = await previewExtraordinaryFeeEditAction(projectId, { id: definitionId, amount, note });
      if (result.ok) setStep({ name: "preview", amount, note, preview: result.data });
      else setError(result.error);
    });
  }

  function handleConfirm(amount: string, note: string, preview: ExtraordinaryFeeEditPreview) {
    setError(null);
    startTransition(async () => {
      const result = await editExtraordinaryFeeAction(projectId, { id: definitionId, amount, note, expectedLots: preview.lots });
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
        <Button type="button" variant="outline" size="sm" aria-label={`Corregir la cuota extraordinaria de ${month}`}>
          <Pencil aria-hidden /> Corregir
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Corregir cuota extraordinaria de {month}</DialogTitle>
        <DialogDescription>
          Las cuotas de los lotes no se modifican: si cambia el valor, a cada lote se le registra un ajuste con la
          diferencia. Los lotes que se vendan después reciben el valor y la nota nuevos.
        </DialogDescription>

        {step.name === "form" ? (
          <form onSubmit={handlePreview} className="mt-5 flex flex-col gap-4" noValidate autoComplete="off">
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${id}-amount`}>Valor por lote (pesos)</Label>
              <Input
                id={`${id}-amount`}
                name="amount"
                inputMode="numeric"
                defaultValue={values.amount}
                aria-invalid={error ? true : undefined}
              />
              <p className="text-xs text-muted-foreground">Valor actual: {formatCOP(group.amount)}</p>
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${id}-note`}>Nota</Label>
              <Textarea
                id={`${id}-note`}
                name="note"
                rows={3}
                maxLength={EXTRAORDINARY_NOTE_MAX}
                defaultValue={values.note}
                aria-describedby={`${id}-note-hint`}
                aria-invalid={error ? true : undefined}
              />
              <p id={`${id}-note-hint`} className="text-xs text-muted-foreground">
                {EXTRAORDINARY_NOTE_HINT}
              </p>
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
            <ExtraSummary preview={step.preview} />
            <PaidWarning preview={step.preview} />
            {errorMessage}
            <div className="mt-2 flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setStep({ name: "form" })} disabled={pending}>
                Volver
              </Button>
              <Button
                type="button"
                onClick={() => handleConfirm(step.amount, step.note, step.preview)}
                disabled={pending}
              >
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
                La cuota extraordinaria de {month} quedó en {formatCOP(step.preview.newAmount)}.{" "}
                {step.adjusted > 0
                  ? `Se registró un ajuste a ${plural(step.adjusted, "lote", "lotes")}.`
                  : "No hubo ajustes a los lotes."}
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

function ExtraSummary({ preview }: { preview: ExtraordinaryFeeEditPreview }) {
  const sign = (n: number) => (n > 0 ? `+${formatCOP(n)}` : formatCOP(n));
  const amountChanged = preview.newAmount !== preview.previousAmount;
  const rows: [string, string][] = amountChanged
    ? [
        ["Valor anterior", formatCOP(preview.previousAmount)],
        ["Valor nuevo", formatCOP(preview.newAmount)],
      ]
    : [["Valor", `${formatCOP(preview.newAmount)} (sin cambio)`]];
  if (preview.newNote !== preview.previousNote) {
    rows.push(["Nota anterior", preview.previousNote], ["Nota nueva", preview.newNote]);
  } else {
    rows.push(["Nota", `${preview.newNote} (sin cambio)`]);
  }
  rows.push(["Lotes con la cuota", plural(preview.lots, "lote", "lotes")]);
  if (amountChanged) {
    rows.push(
      ["Ya pagaron esta cuota", preview.paidLots === null ? "No disponible" : plural(preview.paidLots, "lote", "lotes")],
      ["Total de los ajustes", sign(preview.totalDifference)],
    );
    if (preview.credit > 0) rows.push(["Saldo a favor que se genera", formatCOP(preview.credit)]);
  } else {
    rows.push(["Ajustes", "Ninguno: solo cambia la nota"]);
  }
  return (
    <dl className="divide-y rounded-xl border text-sm" data-testid="extra-fee-edit-preview">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-start justify-between gap-3 px-4 py-2.5">
          <dt className="shrink-0 text-muted-foreground">{label}</dt>
          <dd className="min-w-0 text-right font-semibold break-words whitespace-pre-line">{value}</dd>
        </div>
      ))}
    </dl>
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
