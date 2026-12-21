"use client";

import { useState } from "react";
import { AlertTriangle, History, Pencil, Plus } from "lucide-react";

import { FormDialog, TextField } from "@/components/admin/form-dialog";
import { Button } from "@/components/ui/button";
import { exceedsCap, formatPct } from "@/lib/validation/billing";
import type { BillingSettings } from "@/server/billing-settings";

import {
  recordFeeDaysCorrectionAction,
  recordIbcCorrectionAction,
  recordIbcRateAction,
  recordLateRateCorrectionAction,
  updateBillingSettingsAction,
} from "./actions";

const pctText = (value: string | null) => (value ?? "").replace(".", ",");

/** Aviso cuando el IBC bajó después de guardar la tasa: no se cambia, se cobra el tope. */
export function RateAboveCapNotice({ capPct }: { capPct: string }) {
  return (
    <p
      role="status"
      className="flex items-start gap-2 rounded-xl bg-butter px-3 py-2 text-sm text-butter-ink"
      data-testid="rate-above-cap"
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      La tasa aprobada supera el tope legal de este mes; se cobrará {formatPct(capPct)}.
    </p>
  );
}

/** Texto del campo → porcentaje exacto (`"29,265"` → `"29.265"`), o null si aún no es válido. */
function typedPct(value: string): string | null {
  const v = value.trim();
  return /^\d{1,3}([.,]\d{1,4})?$/.test(v) ? v.replace(",", ".") : null;
}

/**
 * Tasa de mora con el tope legal del mes a la vista. La comprobación aquí es
 * solo ayuda: la que cuenta es la del servidor, con el IBC vigente.
 */
function LateRateField({ settings }: { settings: BillingSettings }) {
  const saved = pctText(settings.lateInterestRatePct);
  const [value, setValue] = useState(saved);
  const locked = settings.lateRateUsedUntil !== null;
  const cap = settings.legalCap?.capPct ?? null;
  const typed = typedPct(value);
  // Solo si la cambia: una tasa guardada antes de que bajara el IBC no impide editar lo demás.
  const tooHigh = !locked && value !== saved && cap !== null && typed !== null && exceedsCap(typed, cap);

  return (
    <div className="flex flex-col gap-2">
      {settings.legalCap?.rateAboveCap ? <RateAboveCapNotice capPct={settings.legalCap.capPct} /> : null}
      <TextField
        label="Tasa de mora (% efectivo anual)"
        name="lateInterestRatePct"
        inputMode="decimal"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        readOnly={locked}
        hint={
          locked
            ? "En uso, no editable: ya se usó en pagos aplicados. Usa «Registrar corrección»."
            : "La aprobada por la asamblea. Cada mes se cobra la menor entre esta y 1,5 × IBC."
        }
      />
      <p className="text-xs font-semibold" data-testid="legal-cap">
        {cap === null
          ? "Tope legal este mes: falta registrar el IBC del mes."
          : `Tope legal este mes: ${formatPct(cap)}`}
      </p>
      {tooHigh && cap !== null ? (
        <p role="alert" className="text-sm text-destructive">
          La tasa supera el tope legal de este mes ({formatPct(cap)}). Escribe una igual o menor.
        </p>
      ) : null}
    </div>
  );
}

export function BillingSettingsForm({ projectId, settings }: { projectId: string; settings: BillingSettings }) {
  return (
    <FormDialog
      trigger={
        <Button variant="outline">
          <Pencil /> Editar
        </Button>
      }
      title="Parámetros de cobro"
      description="Aplican a todas las cuotas del proyecto al calcular la mora."
      action={(data) => updateBillingSettingsAction(projectId, Object.fromEntries(data))}
    >
      <LateRateField settings={settings} />
      <div className="grid grid-cols-2 gap-3">
        <TextField
          label="Día de vencimiento"
          name="feeDueDay"
          inputMode="numeric"
          defaultValue={settings.feeDueDay}
          readOnly={settings.feeDaysUsedUntil !== null}
        />
        <TextField
          label="Último día sin mora"
          name="feeGraceDay"
          inputMode="numeric"
          defaultValue={settings.feeGraceDay}
          readOnly={settings.feeDaysUsedUntil !== null}
        />
      </div>
      {settings.feeDaysUsedUntil !== null ? (
        <p className="-mt-2 text-xs text-muted-foreground">
          Días en uso, no editables: ya se usaron en pagos aplicados. Usa «Registrar corrección».
        </p>
      ) : null}
      <TextField
        label="Abono mínimo en línea (pesos)"
        name="minPartialPayment"
        inputMode="numeric"
        defaultValue={settings.minPartialPayment ?? ""}
        hint="Déjalo vacío para que solo se pueda pagar el total."
      />
      <div className="grid grid-cols-2 gap-3">
        <TextField
          label="Vigencia del pago en Wompi (min)"
          name="checkoutTtlMinutes"
          inputMode="numeric"
          defaultValue={settings.checkoutTtlMinutes}
        />
        <TextField
          label="Margen para reutilizar (min)"
          name="checkoutReuseMarginMinutes"
          inputMode="numeric"
          defaultValue={settings.checkoutReuseMarginMinutes}
        />
      </div>
    </FormDialog>
  );
}

export function IbcRateForm({ defaultMonth }: { defaultMonth: string }) {
  return (
    <FormDialog
      trigger={
        <Button>
          <Plus /> Registrar IBC
        </Button>
      }
      title="Registrar IBC certificado"
      description="Interés bancario corriente certificado por la Superfinanciera. Es nacional: aplica a todos los proyectos."
      action={(data) => recordIbcRateAction(Object.fromEntries(data))}
    >
      <TextField label="Mes" name="month" type="month" defaultValue={defaultMonth} />
      <TextField
        label="IBC (% efectivo anual)"
        name="ratePct"
        inputMode="decimal"
        hint="Si el mes ya tiene IBC y no está en uso, se corrige y queda en la bitácora. Si está en uso, registra una corrección."
      />
    </FormDialog>
  );
}

/** Corrección hacia adelante de un valor en uso (IBC de un mes o tasa del proyecto). */
export function CorrectionForm({
  target,
  earliest,
  label,
}: {
  target: { kind: "ibc"; month: string } | { kind: "late_rate"; projectId: string };
  /** Primer día permitido para la vigencia. */
  earliest: string;
  /** Nombre del valor, para el título. */
  label: string;
}) {
  return (
    <FormDialog
      trigger={
        <Button size="sm" variant="outline">
          <History /> Registrar corrección
        </Button>
      }
      title={`Corregir ${label}`}
      description="El valor en uso no cambia. La corrección rige desde la fecha de vigencia y solo hacia adelante; queda en la bitácora con su motivo."
      action={(data) => {
        const input = Object.fromEntries(data);
        return target.kind === "ibc"
          ? recordIbcCorrectionAction({ ...input, month: target.month })
          : recordLateRateCorrectionAction(target.projectId, input);
      }}
    >
      <TextField label="Nuevo valor (% efectivo anual)" name="ratePct" inputMode="decimal" />
      <TextField
        label="Rige desde"
        name="effectiveFrom"
        type="date"
        min={earliest}
        defaultValue={earliest}
        hint="No puede ser antes de hoy ni de un día ya liquidado en un pago."
      />
      <TextField label="Motivo" name="reason" maxLength={300} />
    </FormDialog>
  );
}

/** Corrección hacia adelante de los días de vencimiento y de gracia. */
export function FeeDaysCorrectionForm({ projectId, earliest }: { projectId: string; earliest: string }) {
  return (
    <FormDialog
      trigger={
        <Button size="sm" variant="outline">
          <History /> Registrar corrección
        </Button>
      }
      title="Corregir los días de vencimiento y de gracia"
      description="Los días en uso no cambian. La corrección rige para las cuotas desde el mes que elijas, solo hacia adelante, y queda en la bitácora con su motivo."
      action={(data) => recordFeeDaysCorrectionAction(projectId, Object.fromEntries(data))}
    >
      <div className="grid grid-cols-2 gap-3">
        <TextField label="Día de vencimiento" name="dueDay" inputMode="numeric" />
        <TextField label="Último día sin mora" name="graceDay" inputMode="numeric" />
      </div>
      <TextField
        label="Rige desde las cuotas de"
        name="effectiveFrom"
        type="month"
        min={earliest.slice(0, 7)}
        defaultValue={earliest.slice(0, 7)}
      />
      <TextField label="Motivo" name="reason" maxLength={300} />
    </FormDialog>
  );
}
