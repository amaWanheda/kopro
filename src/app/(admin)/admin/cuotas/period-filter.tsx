"use client";

import { useState } from "react";

import { NativeSelect } from "@/components/ui/native-select";
import { formatPeriodDay } from "@/lib/dates";

type Mode = "month" | "range";

/** `2026-12-01` → `2026-12`, el formato de la URL. */
const urlMonth = (period: string) => period.slice(0, 7);

/** Opciones de mes agrupadas por año, del más reciente al más antiguo. */
function MonthOptions({ periods }: { periods: string[] }) {
  const years = new Map<string, string[]>();
  for (const period of [...periods].reverse()) {
    const year = period.slice(0, 4);
    years.set(year, [...(years.get(year) ?? []), period]);
  }
  return [...years].map(([year, months]) => (
    <optgroup key={year} label={year}>
      {months.map((period) => (
        <option key={period} value={urlMonth(period)}>
          {formatPeriodDay(period)}
        </option>
      ))}
    </optgroup>
  ));
}

/**
 * Filtro por mes de la tabla de cuotas: un mes concreto o un rango «desde /
 * hasta» (ambos incluidos). Desplegables nativos, que se ven en todos los
 * navegadores, con solo los meses que tienen cuotas.
 */
export function PeriodFilter({
  periods,
  from,
  to,
  onChange,
}: {
  /** Meses con cuotas (`2026-12-01`), del más antiguo al más reciente. */
  periods: string[];
  /** Filtro actual de la URL (`2026-12`). */
  from: string;
  to: string;
  onChange: (range: { from: string; to: string }) => void;
}) {
  const [mode, setMode] = useState<Mode>(from !== to ? "range" : "month");
  // Un mes de la URL sin cuotas sigue apareciendo como elegido.
  const options = [...new Set([...periods, ...[from, to].filter(Boolean).map((m) => `${m}-01`)])].sort();

  function changeMode(next: Mode) {
    setMode(next);
    // Al pasar a «un mes», el rango se reduce a su primer mes.
    if (next === "month" && from !== to) onChange({ from: from || to, to: from || to });
  }

  return (
    <>
      <NativeSelect aria-label="Filtrar por mes o por rango" value={mode} onChange={(e) => changeMode(e.target.value as Mode)}>
        <option value="month">Un mes</option>
        <option value="range">Rango de meses</option>
      </NativeSelect>
      {mode === "month" ? (
        <NativeSelect aria-label="Mes" value={from === to ? from : ""} onChange={(e) => onChange({ from: e.target.value, to: e.target.value })}>
          <option value="">Todos los meses</option>
          <MonthOptions periods={options} />
        </NativeSelect>
      ) : (
        <div className="col-span-2 grid grid-cols-2 gap-3">
          <NativeSelect aria-label="Desde el mes" value={from} onChange={(e) => onChange({ from: e.target.value, to })}>
            <option value="">Desde el inicio</option>
            <MonthOptions periods={options.filter((p) => !to || urlMonth(p) <= to)} />
          </NativeSelect>
          <NativeSelect aria-label="Hasta el mes" value={to} onChange={(e) => onChange({ from, to: e.target.value })}>
            <option value="">Hasta el final</option>
            <MonthOptions periods={options.filter((p) => !from || urlMonth(p) >= from)} />
          </NativeSelect>
        </div>
      )}
    </>
  );
}
