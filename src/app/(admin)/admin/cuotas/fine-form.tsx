"use client";

import { Gavel } from "lucide-react";

import { FormDialog, SelectField, TextField } from "@/components/admin/form-dialog";
import { Button } from "@/components/ui/button";
import { todayInBogota } from "@/lib/dates";

import { recordFineAction } from "./actions";
import { FULL_MONTH_NAMES } from "./generate-fees";

const MONTH_OPTIONS = FULL_MONTH_NAMES.map((label, i) => ({ value: String(i + 1).padStart(2, "0"), label }));

/** Multa a un solo lote vendido. Puede haber varias por lote y periodo; no genera intereses. */
export function FineForm({ projectId }: { projectId: string }) {
  const thisYear = Number(todayInBogota().slice(0, 4));
  const years = [thisYear - 1, thisYear, thisYear + 1].map((y) => ({ value: String(y), label: String(y) }));
  return (
    <FormDialog
      trigger={
        <Button variant="outline">
          <Gavel /> Registrar multa
        </Button>
      }
      title="Registrar multa"
      description="Para un solo lote con propietario. La multa no genera intereses de mora y no se edita ni se borra: se corrige con un ajuste."
      submitLabel="Registrar multa"
      action={(data) => recordFineAction(projectId, Object.fromEntries(data))}
    >
      {/* Desplegables y no `type="month"`, que Safari no muestra. */}
      <div className="grid grid-cols-2 gap-3">
        <SelectField label="Mes" name="month" options={MONTH_OPTIONS} placeholder="Elige el mes" />
        <SelectField label="Año" name="year" options={years} defaultValue={String(thisYear)} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <TextField label="Manzana" name="blockNumber" autoCapitalize="characters" />
        <TextField label="Lote" name="lotNumber" autoCapitalize="characters" />
      </div>
      <TextField label="Valor de la multa (pesos)" name="amount" inputMode="numeric" hint="Sin decimales (p. ej. 80.000)." />
      <TextField label="Motivo" name="reason" maxLength={300} hint="Obligatorio, máximo 300 caracteres." />
      <TextField
        label="Acta o decisión del consejo"
        name="reference"
        maxLength={120}
        hint="P. ej. Acta del consejo 5 de 2026."
      />
    </FormDialog>
  );
}
