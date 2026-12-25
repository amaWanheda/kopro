"use client";

import { useId, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Plus } from "lucide-react";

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
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import {
  EXTRAORDINARY_NOTE_HINT,
  EXTRAORDINARY_NOTE_MAX,
  FEE_KIND_LABELS,
  GENERATED_FEE_KINDS,
  GENERATION_HORIZON_MONTHS,
  MAX_GENERATION_MONTHS,
  type GeneratedFeeKind,
} from "@/config/fees";
import { generationMonthOptions, monthRange } from "@/lib/fee-months";
import { formatCOP } from "@/lib/money";
import type { FeeGenerationOptions, FeeGenerationPreview, FeeGenerationResult } from "@/server/fees";

import { generateFeesAction, previewFeeGenerationAction } from "./actions";

/** `periods`: meses elegidos como `YYYY-MM`. */
type Values = { periods: string[]; kind: string; amount: string; assemblyReference: string; note: string };
const EMPTY: Values = { periods: [], kind: "", amount: "", assemblyReference: "", note: "" };

type Step =
  | { name: "form" }
  | { name: "preview"; preview: FeeGenerationPreview }
  | { name: "done"; preview: FeeGenerationPreview; result: FeeGenerationResult };

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("es-CO")} ${n === 1 ? one : many}`;
const lotsText = (n: number) => plural(n, "lote", "lotes");
const feesText = (n: number) => plural(n, "cuota", "cuotas");
const monthsText = (n: number) => plural(n, "mes", "meses");

const MONTH_NAMES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"] as const;
export const FULL_MONTH_NAMES = [
  "Enero",
  "Febrero",
  "Marzo",
  "Abril",
  "Mayo",
  "Junio",
  "Julio",
  "Agosto",
  "Septiembre",
  "Octubre",
  "Noviembre",
  "Diciembre",
] as const;

/** `2027-01` → «Enero 2027». */
const longMonth = (month: string) => `${FULL_MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

/** `2027-01-01` o `2027-01` → «ene 2027». */
const shortMonth = (period: string) => `${MONTH_NAMES[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;

/** «ene 2027, mar 2027 y abr 2027». */
function periodsText(periods: readonly string[]): string {
  const names = periods.map(shortMonth);
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} y ${names.at(-1)}`;
}

/**
 * Generar cuotas en dos pasos: datos (rango «Desde»–«Hasta» que solo ofrece
 * meses sin la ordinaria) y vista previa (meses, lotes, cuotas nuevas y las
 * omitidas por existir). Nada se crea hasta confirmar.
 *
 * `options.occupiedMonths` viene del servidor (proyecto de la sesión) y
 * `currentMonth` es el mes en curso en America/Bogota (`2026-12`). El servidor
 * vuelve a validar los meses al generar.
 */
export function GenerateFees({
  projectId,
  options,
  currentMonth,
}: {
  projectId: string;
  options: FeeGenerationOptions;
  currentMonth: string;
}) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Values>(EMPTY);
  const [kind, setKind] = useState<GeneratedFeeKind>("ordinary");
  const [range, setRange] = useState({ from: "", to: "" });

  // Las opciones se recalculan en cada render a partir del tipo: la ordinaria
  // excluye los meses ocupados; la extraordinaria ofrece todos.
  const monthOptions = (from: string) =>
    generationMonthOptions({
      kind,
      occupied: options.occupiedMonths,
      currentMonth,
      from,
      horizon: GENERATION_HORIZON_MONTHS,
      maxMonths: MAX_GENERATION_MONTHS,
    });
  const { fromOptions } = monthOptions("");
  // Si al cambiar el tipo el mes elegido deja de ser válido, se descarta.
  const from = fromOptions.includes(range.from) ? range.from : "";
  const { toOptions } = monthOptions(from);
  const to = toOptions.includes(range.to) ? range.to : "";
  const noFreeMonths = fromOptions.length === 0;

  function changeFrom(next: string) {
    // «Hasta» se reinicia si queda fuera del rango que permite el nuevo «Desde».
    const allowed = monthOptions(next).toOptions;
    setRange({ from: next, to: allowed.includes(to) ? to : "" });
  }
  const [step, setStep] = useState<Step>({ name: "form" });
  const [error, setError] = useState<{ message: string; fields: Record<string, string> } | null>(null);
  const [pending, startTransition] = useTransition();

  function reset(next: boolean) {
    setOpen(next);
    setError(null);
    setStep({ name: "form" });
    if (!next) {
      setValues(EMPTY);
      setKind("ordinary");
      setRange({ from: "", to: "" });
    }
  }

  function handlePreview(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const data: Values = {
      periods: from && to ? monthRange(from, to) : [],
      kind,
      amount: String(form.get("amount") ?? ""),
      assemblyReference: String(form.get("assemblyReference") ?? ""),
      note: kind === "extraordinary" ? String(form.get("note") ?? "") : "",
    };
    setValues(data);
    setError(null);
    startTransition(async () => {
      const result = await previewFeeGenerationAction(projectId, data);
      if (result.ok) setStep({ name: "preview", preview: result.data });
      else setError({ message: result.error, fields: result.fields ?? {} });
    });
  }

  function handleConfirm(preview: FeeGenerationPreview) {
    setError(null);
    startTransition(async () => {
      const result = await generateFeesAction(projectId, { ...values, expectedNewFees: preview.newFees });
      if (result.ok) setStep({ name: "done", preview, result: result.data });
      else setError({ message: result.error, fields: {} });
    });
  }

  const errorMessage = error ? (
    <p role="alert" className="text-sm text-destructive">
      {error.message}
    </p>
  ) : null;

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogTrigger asChild>
        <Button>
          <Plus /> Generar cuotas
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Generar cuotas</DialogTitle>
        <DialogDescription>
          Se generan para todos los lotes del proyecto con residente asignado, con el mismo valor en cada mes que
          marques. Los lotes sin residente no reciben cuota.
        </DialogDescription>

        {step.name === "form" ? (
          <form onSubmit={handlePreview} className="mt-5 flex flex-col gap-4" noValidate autoComplete="off">
            <Field label="Tipo" name="kind" error={error?.fields.kind}>
              {(control) => (
                <NativeSelect
                  {...control}
                  value={kind}
                  onChange={(e) => setKind(e.target.value === "extraordinary" ? "extraordinary" : "ordinary")}
                >
                  {GENERATED_FEE_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {FEE_KIND_LABELS[kind]}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
            <MonthRange
              lots={options.lots}
              ordinaryOnly={kind === "ordinary"}
              from={from}
              to={to}
              fromOptions={fromOptions}
              toOptions={toOptions}
              onFromChange={changeFrom}
              onToChange={(next) => setRange({ from, to: next })}
              error={error?.fields.periods}
            />
            <Field
              label="Valor por lote y mes (pesos)"
              name="amount"
              error={error?.fields.amount}
              hint="El mismo para todos los lotes, sin decimales (p. ej. 348.000)."
            >
              {(control) => <Input {...control} inputMode="numeric" defaultValue={values.amount} />}
            </Field>
            {kind === "extraordinary" ? (
              <Field
                label="Nota"
                name="note"
                error={error?.fields.note}
                hint={`${EXTRAORDINARY_NOTE_HINT} Entre 10 y ${EXTRAORDINARY_NOTE_MAX} caracteres; si eliges varios meses, todos llevan la misma.`}
              >
                {(control) => <Textarea {...control} defaultValue={values.note} maxLength={EXTRAORDINARY_NOTE_MAX} rows={3} />}
              </Field>
            ) : null}
            <Field
              label="Acta de asamblea (opcional)"
              name="assemblyReference"
              error={error?.fields.assemblyReference}
              hint="Si la hay, p. ej. Acta 12 de 2026."
            >
              {(control) => <Input {...control} defaultValue={values.assemblyReference} maxLength={120} />}
            </Field>
            {error && Object.keys(error.fields).length === 0 ? errorMessage : null}
            <div className="mt-2 flex justify-end gap-2">
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  Cancelar
                </Button>
              </DialogClose>
              <Button type="submit" disabled={pending || noFreeMonths}>
                {pending ? "Calculando…" : "Ver vista previa"}
              </Button>
            </div>
          </form>
        ) : null}

        {step.name === "preview" ? (
          <div className="mt-5 flex flex-col gap-4">
            <Summary preview={step.preview} note={values.note} />
            {step.preview.overdueMonths > 0 && step.preview.newFees > 0 ? (
              <p className="flex gap-2 rounded-xl bg-butter p-3 text-sm text-butter-ink">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                En {monthsText(step.preview.overdueMonths)} de los elegidos ya pasó el último día sin mora: esas cuotas nacen
                vencidas y causan mora desde el día siguiente al vencimiento.
              </p>
            ) : null}
            {step.preview.newFees === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="nothing-to-generate">
                {step.preview.lots === 0
                  ? "Ningún lote del proyecto tiene residente asignado: no hay a quién generar cuotas."
                  : "Todos los lotes con residente ya tienen la cuota ordinaria de esos meses: no hay nada que generar."}
              </p>
            ) : (
              <p className="text-sm font-semibold" data-testid="confirm-text">
                {`¿Confirmas ${feesText(step.preview.newFees)} ${step.preview.kind === "extraordinary" ? "extraordinarias" : "ordinarias"} de ${formatCOP(step.preview.amount)} (${periodsText(step.preview.periods)})?`}{" "}
                <span className="font-normal text-muted-foreground">
                  Las cuotas no se editan ni se borran: se corrigen con un ajuste.
                </span>
              </p>
            )}
            {errorMessage}
            <div className="mt-2 flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setStep({ name: "form" })} disabled={pending}>
                Volver
              </Button>
              <Button
                type="button"
                onClick={() => handleConfirm(step.preview)}
                disabled={pending || step.preview.newFees === 0}
              >
                {pending ? "Generando…" : `Generar ${feesText(step.preview.newFees)}`}
              </Button>
            </div>
          </div>
        ) : null}

        {step.name === "done" ? (
          <div className="mt-5 flex flex-col gap-4" role="status" data-testid="generation-result">
            <p className="flex gap-2 text-sm">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
              <span>
                Se generaron {feesText(step.result.created)} {FEE_KIND_LABELS[step.preview.kind].toLowerCase()}
                {step.result.created === 1 ? "" : "s"} ({periodsText(step.preview.periods)}) por {formatCOP(step.result.totalAmount)}.
                {step.result.skipped > 0
                  ? ` Se omitieron ${feesText(step.result.skipped)} que ya existían: no se tocaron ni se duplicaron.`
                  : ""}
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

function Summary({ preview, note }: { preview: FeeGenerationPreview; note: string }) {
  const rows: [string, string][] = [
    ["Meses", `${monthsText(preview.months)}: ${periodsText(preview.periods)}`],
    ["Tipo", FEE_KIND_LABELS[preview.kind]],
    ...(preview.kind === "extraordinary" ? ([["Nota", note.trim()]] as [string, string][]) : []),
    ["Valor por lote y mes", formatCOP(preview.amount)],
    ["Lotes con residente", lotsText(preview.lots)],
    ["Cuotas nuevas", feesText(preview.newFees)],
    ["Omitidas por existir (no se tocan)", feesText(preview.skippedFees)],
    ["Valor total", formatCOP(preview.totalAmount)],
  ];
  return (
    <dl className="divide-y rounded-xl border text-sm" data-testid="fee-preview">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-center justify-between gap-3 px-4 py-2.5">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="text-right font-semibold break-words whitespace-pre-line">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Rango de meses. «Desde» ofrece solo meses sin la ordinaria desde el mes en
 * curso; «Hasta», desde el elegido hasta el mes anterior al siguiente ocupado,
 * para que el rango nunca incluya un mes con cuota.
 */
function MonthRange({
  lots,
  ordinaryOnly,
  from,
  to,
  fromOptions,
  toOptions,
  onFromChange,
  onToChange,
  error,
}: {
  lots: number;
  ordinaryOnly: boolean;
  from: string;
  to: string;
  fromOptions: readonly string[];
  toOptions: readonly string[];
  onFromChange: (month: string) => void;
  onToChange: (month: string) => void;
  error?: string;
}) {
  const id = useId();
  const chosen = from && to ? monthRange(from, to).length : 0;

  return (
    <fieldset className="flex flex-col gap-2" aria-describedby={error ? `${id}-error` : `${id}-hint`}>
      <legend className="text-sm font-semibold">Meses</legend>
      {lots === 0 ? (
        <p className="text-sm text-muted-foreground">Ningún lote del proyecto tiene residente asignado.</p>
      ) : null}
      {fromOptions.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="no-months">
          Todos los meses ya tienen cuota. Para cambiar su monto, usa «Editar monto» en la lista.
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-3" data-testid="month-range">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-from`}>Desde</Label>
            <NativeSelect
              id={`${id}-from`}
              aria-invalid={error ? true : undefined}
              value={from}
              onChange={(e) => onFromChange(e.target.value)}
            >
              <option value="" disabled>
                Elige el mes
              </option>
              {fromOptions.map((month) => (
                <option key={month} value={month}>
                  {longMonth(month)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${id}-to`}>Hasta</Label>
            <NativeSelect
              id={`${id}-to`}
              aria-invalid={error ? true : undefined}
              value={to}
              disabled={!from}
              onChange={(e) => onToChange(e.target.value)}
            >
              <option value="" disabled>
                {from ? "Elige el mes" : "Elige primero «Desde»"}
              </option>
              {toOptions.map((month) => (
                <option key={month} value={month}>
                  {longMonth(month)}
                </option>
              ))}
            </NativeSelect>
          </div>
        </div>
      )}
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {chosen > 0 ? `Rango de ${monthsText(chosen)}, ambos incluidos. ` : ""}
        {ordinaryOnly ? "No se ofrecen los meses que ya tienen la cuota ordinaria. " : ""}
        Máximo {MAX_GENERATION_MONTHS} meses.
      </p>
      {error ? (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

type FieldControlProps = {
  id: string;
  name: string;
  "aria-invalid": true | undefined;
  "aria-describedby": string | undefined;
};

/** Campo con su etiqueta, ayuda y error; pasa `id`, `name` y ARIA al control. */
function Field({
  label,
  name,
  hint,
  error,
  children,
}: {
  label: string;
  name: string;
  hint?: string;
  error?: string;
  children: (control: FieldControlProps) => ReactNode;
}) {
  const id = useId();
  const describedBy = [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      {children({ id, name, "aria-invalid": error ? true : undefined, "aria-describedby": describedBy })}
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
