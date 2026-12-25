"use client";

import { FileMinus } from "lucide-react";
import { useId, useState, useTransition, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatCOP } from "@/lib/money";

import { issueCreditNoteAction } from "./actions";

export type CreditableLineView = { id: string; lineNumber: number; description: string; total: number; maxCreditable: number };

type FormError = { message: string; fields: Record<string, string> } | null;

/**
 * Emitir una nota crédito (rebaja) sobre una factura aceptada: cuánto se
 * acredita de cada línea (como máximo lo que le queda) y el motivo, que va en la
 * nota y lo ve el residente. Lo rebajado queda como saldo a favor del lote.
 */
export function CreditNoteDialog({
  projectId,
  invoiceId,
  invoiceLabel,
  lines,
}: {
  projectId: string;
  invoiceId: string;
  invoiceLabel: string;
  lines: CreditableLineView[];
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<FormError>(null);
  const [done, setDone] = useState<number | null>(null);
  const [pending, startTransition] = useTransition();
  const reasonId = useId();
  const creditable = lines.filter((l) => l.maxCreditable > 0);

  function reset(next: boolean) {
    setOpen(next);
    setError(null);
    if (next) setDone(null);
  }

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const input = {
      invoiceId,
      reason: String(form.get("reason") ?? ""),
      lines: creditable.map((l) => ({ invoiceLineId: l.id, amount: String(form.get(`line-${l.id}`) ?? "") })),
    };
    setError(null);
    startTransition(async () => {
      const result = await issueCreditNoteAction(projectId, input);
      if (result.ok) {
        setDone(result.data.total);
        setOpen(false);
      } else setError({ message: result.error, fields: result.fields ?? {} });
    });
  }

  return (
    <div className="flex flex-col items-end gap-2">
      <Dialog open={open} onOpenChange={reset}>
        <DialogTrigger asChild>
          <Button>
            <FileMinus /> Emitir nota crédito
          </Button>
        </DialogTrigger>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogTitle>Emitir nota crédito sobre {invoiceLabel}</DialogTitle>
          <DialogDescription>
            Rebaja de algo ya pagado y facturado. Escribe cuánto se acredita de cada línea (IVA incluido); lo rebajado queda
            como saldo a favor del lote y la nota se envía a la DIAN en segundo plano. No se puede deshacer.
          </DialogDescription>
          <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-4" noValidate autoComplete="off">
            <ul className="flex flex-col gap-3" aria-label="Líneas de la factura">
              {creditable.map((line) => (
                <li key={line.id} className="flex flex-col gap-1">
                  <Label htmlFor={`line-${line.id}`}>
                    Línea {line.lineNumber}: {line.description}
                  </Label>
                  <Input
                    id={`line-${line.id}`}
                    name={`line-${line.id}`}
                    inputMode="numeric"
                    placeholder="0"
                    aria-describedby={`line-${line.id}-hint`}
                  />
                  <p id={`line-${line.id}-hint`} className="text-xs text-muted-foreground">
                    Total {formatCOP(line.total)} · Máximo acreditable {formatCOP(line.maxCreditable)}
                  </p>
                </li>
              ))}
            </ul>
            {error?.fields.lines ? (
              <p role="alert" className="text-xs text-destructive">
                {error.fields.lines}
              </p>
            ) : null}
            <div className="flex flex-col gap-1">
              <Label htmlFor={reasonId}>Motivo (obligatorio)</Label>
              <Textarea
                id={reasonId}
                name="reason"
                rows={3}
                maxLength={500}
                aria-invalid={error?.fields.reason ? true : undefined}
                aria-describedby={`${reasonId}-hint`}
              />
              <p id={`${reasonId}-hint`} className="text-xs text-muted-foreground">
                Va en la nota crédito y lo ve el residente. Sin datos personales.
              </p>
              {error?.fields.reason ? (
                <p role="alert" className="text-xs text-destructive">
                  {error.fields.reason}
                </p>
              ) : null}
            </div>
            {error && !error.fields.lines && !error.fields.reason ? (
              <p role="alert" className="text-sm text-destructive">
                {error.message}
              </p>
            ) : null}
            <div className="mt-2 flex justify-end gap-2">
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  Cancelar
                </Button>
              </DialogClose>
              <Button type="submit" disabled={pending}>
                {pending ? "Emitiendo…" : "Emitir nota crédito"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      {done !== null ? (
        <p role="status" className="text-sm text-muted-foreground">
          Nota crédito por {formatCOP(done)} en curso. El saldo a favor ya está en el lote.
        </p>
      ) : null}
    </div>
  );
}
