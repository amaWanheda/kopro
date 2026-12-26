"use client";

import { createContext, use, useId, useState, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  CURRENT_FEE_OPTION_LABELS,
  CURRENT_FEE_OPTIONS,
  daysInMonth,
  EXTRA_FEE_AMOUNT_FIELD,
  EXTRA_FEE_OPTION_FIELD,
  proratedFee,
  type CurrentFeeOption,
  type CurrentMonthFeeInfo,
} from "@/lib/current-fee";
import { formatPeriodDay } from "@/lib/dates";
import { formatCOP } from "@/lib/money";

export type { CurrentMonthFeeInfo } from "@/lib/current-fee";

const CurrentFeeContext = createContext<CurrentMonthFeeInfo | null>(null);

export function CurrentFeeProvider({ value, children }: { value: CurrentMonthFeeInfo | null; children: ReactNode }) {
  return <CurrentFeeContext value={value}>{children}</CurrentFeeContext>;
}

export const useCurrentMonthFee = () => use(CurrentFeeContext);

/**
 * Las cuatro opciones (completa, proporcional, ninguna u otro monto) de una
 * cuota del mes, sin ninguna marcada. También la usa la importación de residentes.
 */
export function FeeOptions({
  label,
  optionName,
  amountName,
  amount,
  today,
}: {
  label: string;
  optionName: string;
  amountName: string;
  amount: number;
  today: string;
}) {
  const [option, setOption] = useState<CurrentFeeOption | null>(null);
  const id = useId();
  const total = daysInMonth(today);
  const remaining = total - Number(today.slice(8, 10)) + 1;
  const amounts: Record<CurrentFeeOption, string> = {
    full: formatCOP(amount),
    proportional: `${formatCOP(proratedFee(amount, today))} (${remaining} de ${total} días)`,
    none: formatCOP(0),
    manual: `hasta ${formatCOP(amount)}`,
  };
  return (
    <>
      <div role="radiogroup" aria-label={label} className="flex flex-col gap-2">
        {CURRENT_FEE_OPTIONS.map((value) => (
          <label key={value} className="flex items-start gap-2 text-sm max-lg:min-h-11 max-lg:py-1">
            <input
              type="radio"
              name={optionName}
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
          <Input id={`${id}-amount`} name={amountName} inputMode="numeric" placeholder="p. ej. 120.000" />
        </div>
      ) : null}
    </>
  );
}

/**
 * Aviso y elección de las cuotas del mes en curso para los lotes nuevos (que
 * pasan a vendido): la ordinaria y cada extraordinaria, con su nota. El servidor
 * exige cada elección solo si algún lote nuevo aún no tiene esa cuota.
 */
export function CurrentFeeChoice({ info }: { info: CurrentMonthFeeInfo }) {
  const month = formatPeriodDay(info.period);
  return (
    <div className="flex flex-col gap-3">
      {info.ordinary !== null ? (
        <fieldset className="rounded-xl border border-butter-ink/30 bg-butter/40 p-4" data-testid="current-fee-choice">
          <legend className="px-1 text-sm font-semibold">Cuota de {month}</legend>
          <p className="mb-3 flex gap-2 text-sm">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              Este mes ya tiene la cuota ordinaria generada para los demás lotes ({formatCOP(info.ordinary)}). Elige qué
              hacer con la de los lotes nuevos. Los meses siguientes ya generados se les crean completos. La mora de esta
              cuota corre solo desde el día siguiente al alta.
            </span>
          </p>
          <FeeOptions
            label="Cuota del mes en curso"
            optionName="currentFeeOption"
            amountName="currentFeeAmount"
            amount={info.ordinary}
            today={info.today}
          />
        </fieldset>
      ) : null}
      {info.extraordinary.map((extra) => (
        <fieldset
          key={extra.id}
          className="rounded-xl border border-butter-ink/30 bg-butter/40 p-4"
          data-testid="extra-fee-choice"
        >
          <legend className="px-1 text-sm font-semibold">
            Cuota extraordinaria de {month} · {formatCOP(extra.amount)}
          </legend>
          <p className="mb-2 text-sm whitespace-pre-line break-words" data-testid="extra-fee-note">
            Nota: {extra.note}
          </p>
          <p className="mb-3 flex gap-2 text-sm">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              Los demás lotes con propietario ya tienen esta cuota. Elige qué hacer con la de los lotes nuevos. Las
              extraordinarias de los meses siguientes ya creadas se les aplican completas. No genera intereses de mora.
            </span>
          </p>
          <FeeOptions
            label={`Cuota extraordinaria de ${formatCOP(extra.amount)}`}
            optionName={`${EXTRA_FEE_OPTION_FIELD}${extra.id}`}
            amountName={`${EXTRA_FEE_AMOUNT_FIELD}${extra.id}`}
            amount={extra.amount}
            today={info.today}
          />
        </fieldset>
      ))}
    </div>
  );
}
