"use client";

import { useEffect, useId, useState, useTransition, type FormEvent, type ReactNode } from "react";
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
import { FEE_KIND_LABELS, GENERATED_FEE_KINDS, MAX_GENERATION_MONTHS } from "@/config/fees";
import { todayInBogota } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import type { FeeGenerationPreview, FeeGenerationResult, FeeMonth } from "@/server/fees";

import { generateFeesAction, listFeeMonthsAction, previewFeeGenerationAction } from "./actions";

/** `periods`: meses elegidos como `YYYY-MM`. */
type Values = { periods: string[]; kind: string; amount: string; assemblyReference: string };
const EMPTY: Values = { periods: [], kind: "", amount: "", assemblyReference: "" };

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

/** `2027-01-01` o `2027-01` → «ene 2027». */
const shortMonth = (period: string) => `${MONTH_NAMES[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;

/** «ene 2027, mar 2027 y abr 2027». */
function periodsText(periods: readonly string[]): string {
  const names = periods.map(shortMonth);
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} y ${names.at(-1)}`;
}

/**
 * Generar cuotas en dos pasos: datos (los meses se marcan de una lista del año
 * con los que aún no tienen la ordinaria) y vista previa (meses, lotes, cuotas
 * nuevas y las omitidas por existir). Nada se crea hasta confirmar.
 */
export function GenerateFees({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Values>(EMPTY);
  const [kind, setKind] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [step, setStep] = useState<Step>({ name: "form" });
  const [error, setError] = useState<{ message: string; fields: Record<string, string> } | null>(null);
  const [pending, startTransition] = useTransition();

  function reset(next: boolean) {
    setOpen(next);
    setError(null);
    setStep({ name: "form" });
    if (!next) {
      setValues(EMPTY);
      setKind("");
      setSelected(new Set());
    }
  }

  function handlePreview(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const data: Values = {
      periods: [...selected].sort(),
      kind,
      amount: String(form.get("amount") ?? ""),
      assemblyReference: String(form.get("assemblyReference") ?? ""),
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
                <NativeSelect {...control} value={kind} onChange={(e) => setKind(e.target.value)}>
                  <option value="" disabled>
                    Elige el tipo
                  </option>
                  {GENERATED_FEE_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {FEE_KIND_LABELS[kind]}
                    </option>
                  ))}
                </NativeSelect>
              )}
            </Field>
            <MonthPicker
              projectId={projectId}
              kind={kind}
              selected={selected}
              onChange={setSelected}
              error={error?.fields.periods}
            />
            <Field
              label="Valor por lote y mes (pesos)"
              name="amount"
              error={error?.fields.amount}
              hint="El aprobado por la asamblea, sin decimales (p. ej. 348.000)."
            >
              {(control) => <Input {...control} inputMode="numeric" defaultValue={values.amount} />}
            </Field>
            <Field
              label="Acta de asamblea"
              name="assemblyReference"
              error={error?.fields.assemblyReference}
              hint="La que aprobó el valor, p. ej. Acta 12 de 2026."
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
              <Button type="submit" disabled={pending}>
                {pending ? "Calculando…" : "Ver vista previa"}
              </Button>
            </div>
          </form>
        ) : null}

        {step.name === "preview" ? (
          <div className="mt-5 flex flex-col gap-4">
            <Summary preview={step.preview} />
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

function Summary({ preview }: { preview: FeeGenerationPreview }) {
  const rows: [string, string][] = [
    ["Meses", `${monthsText(preview.months)}: ${periodsText(preview.periods)}`],
    ["Tipo", FEE_KIND_LABELS[preview.kind]],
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
          <dd className="text-right font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Meses del año para marcar. En la ordinaria solo aparecen los que aún tienen
 * lotes con residente sin cuota; en la extraordinaria, los 12. Se pueden marcar
 * meses de varios años: la selección se conserva al cambiar de año.
 */
function MonthPicker({
  projectId,
  kind,
  selected,
  onChange,
  error,
}: {
  projectId: string;
  kind: string;
  selected: ReadonlySet<string>;
  onChange: (next: ReadonlySet<string>) => void;
  error?: string;
}) {
  const thisYear = Number(todayInBogota().slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const [data, setData] = useState<{ year: number; lots: number; months: FeeMonth[] } | { year: number; error: string } | null>(
    null,
  );
  const id = useId();

  useEffect(() => {
    let active = true;
    void listFeeMonthsAction(projectId, year).then((result) => {
      if (!active) return;
      setData(result.ok ? { year, ...result.data } : { year, error: result.error });
    });
    return () => {
      active = false;
    };
  }, [projectId, year]);

  const toggle = (value: string) => {
    const next = new Set(selected);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    onChange(next);
  };

  const loaded = data && data.year === year ? data : null;
  const months = loaded && "months" in loaded ? loaded.months : [];
  // Una sola ordinaria por mes: los meses que ya la tienen no aparecen.
  const visible = kind === "ordinary" ? months.filter((m) => !m.defined) : months;
  const hidden = months.length - visible.length;

  return (
    <fieldset className="flex flex-col gap-2" aria-describedby={error ? `${id}-error` : `${id}-hint`}>
      <div className="flex items-center justify-between gap-3">
        <legend className="text-sm font-semibold">Meses</legend>
        <NativeSelect
          aria-label="Año"
          className="w-28"
          value={String(year)}
          onChange={(e) => setYear(Number(e.target.value))}
        >
          {[thisYear - 1, thisYear, thisYear + 1].map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </NativeSelect>
      </div>
      {!loaded ? (
        <p className="text-sm text-muted-foreground">Cargando meses…</p>
      ) : "error" in loaded ? (
        <p role="alert" className="text-sm text-destructive">
          {loaded.error}
        </p>
      ) : loaded.lots === 0 ? (
        <p className="text-sm text-muted-foreground">Ningún lote del proyecto tiene residente asignado.</p>
      ) : visible.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="no-months">
          Todos los meses de {year} ya tienen la cuota ordinaria. Para cambiar su monto, usa «Editar monto» en la lista.
        </p>
      ) : (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4" data-testid="month-picker">
          {visible.map((m) => {
            const value = m.period.slice(0, 7);
            return (
              <label
                key={m.period}
                className="flex cursor-pointer items-start gap-2 rounded-lg border p-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5"
              >
                <input
                  type="checkbox"
                  className="mt-0.5 accent-primary"
                  checked={selected.has(value)}
                  onChange={() => toggle(value)}
                />
                <span>{FULL_MONTH_NAMES[Number(value.slice(5, 7)) - 1]}</span>
              </label>
            );
          })}
        </div>
      )}
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {selected.size > 0 ? `Elegidos: ${periodsText([...selected].sort())}. ` : ""}
        {kind === "ordinary" && hidden > 0
          ? `No aparecen ${plural(hidden, "mes", "meses")} de ${year} que ya tienen la cuota ordinaria. `
          : ""}
        {kind === "" ? "Elige el tipo para ver solo los meses sin cuota. " : ""}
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
