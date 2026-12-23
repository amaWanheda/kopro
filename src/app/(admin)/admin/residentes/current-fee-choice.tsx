"use client";

import { createContext, use, useId, useState, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  CURRENT_FEE_OPTION_LABELS,
  CURRENT_FEE_OPTIONS,
  daysInMonth,
  proratedFee,
  type CurrentFeeOption,
} from "@/lib/current-fee";
import { formatPeriodDay } from "@/lib/dates";
import { formatCOP } from "@/lib/money";

/** Cuota del mes en curso ya generada para los demás lotes, y el día de hoy en Colombia. */
export type CurrentMonthFeeInfo = { period: string; amount: number; today: string };

const CurrentFeeContext = createContext<CurrentMonthFeeInfo | null>(null);

export function CurrentFeeProvider({ value, children }: { value: CurrentMonthFeeInfo | null; children: ReactNode }) {
  return <CurrentFeeContext value={value}>{children}</CurrentFeeContext>;
}

export const useCurrentMonthFee = () => use(CurrentFeeContext);

/**
 * Aviso y elección de la cuota del mes en curso para los lotes nuevos del
 * residente. El servidor la exige solo si algún lote nuevo aún no la tiene.
 */
export function CurrentFeeChoice({ info }: { info: CurrentMonthFeeInfo }) {
  const [option, setOption] = useState<CurrentFeeOption | null>(null);
  const id = useId();
  const total = daysInMonth(info.today);
  const remaining = total - Number(info.today.slice(8, 10)) + 1;
  const amounts: Record<CurrentFeeOption, string> = {
    full: formatCOP(info.amount),
    proportional: `${formatCOP(proratedFee(info.amount, info.today))} (${remaining} de ${total} días)`,
    none: formatCOP(0),
    manual: `hasta ${formatCOP(info.amount)}`,
  };

  return (
    <fieldset className="rounded-xl border border-butter-ink/30 bg-butter/40 p-4" data-testid="current-fee-choice">
      <legend className="px-1 text-sm font-semibold">Cuota de {formatPeriodDay(info.period)}</legend>
      <p className="mb-3 flex gap-2 text-sm">
        <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>
          Este mes ya tiene la cuota ordinaria generada para los demás lotes ({formatCOP(info.amount)}). Elige qué hacer
          con la de los lotes nuevos. Los meses siguientes ya generados se les crean completos. La mora de esta cuota
          corre solo desde el día siguiente al alta.
        </span>
      </p>
      <div role="radiogroup" aria-label="Cuota del mes en curso" className="flex flex-col gap-2">
        {CURRENT_FEE_OPTIONS.map((value) => (
          <label key={value} className="flex items-start gap-2 text-sm max-lg:min-h-11 max-lg:py-1">
            <input
              type="radio"
              name="currentFeeOption"
              value={value}
              checked={option === value}
              onChange={() => setOption(value)}
              className="mt-1 accent-primary"
            />
            <span>
              <span className="font-semibold">{CURRENT_FEE_OPTION_LABELS[value]}</span>{" "}
              <span className="text-muted-foreground">· {amounts[value]}</span>
            </span>
          </label>
        ))}
      </div>
      {option === "manual" ? (
        <div className="mt-3 flex flex-col gap-2">
          <Label htmlFor={`${id}-amount`}>Monto de este mes (pesos)</Label>
          <Input id={`${id}-amount`} name="currentFeeAmount" inputMode="numeric" placeholder="p. ej. 120.000" />
        </div>
      ) : null}
    </fieldset>
  );
}
