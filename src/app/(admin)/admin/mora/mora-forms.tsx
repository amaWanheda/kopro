"use client";

import { History, Pencil, Plus } from "lucide-react";

import { FormDialog, TextField } from "@/components/admin/form-dialog";
import { Button } from "@/components/ui/button";
import type { BillingSettings } from "@/server/billing-settings";

import {
  recordFeeDaysCorrectionAction,
  recordIbcCorrectionAction,
  recordIbcRateAction,
  updateBillingSettingsAction,
} from "./actions";

export function BillingSettingsForm({ projectId, settings }: { projectId: string; settings: BillingSettings }) {
  return (
    <FormDialog
      trigger={
        <Button variant="outline">
          <Pencil /> Editar
        </Button>
      }
      title="Parámetros de cobro"
      description="Aplican a todas las cuotas del proyecto al calcular la mora. La tasa de mora no se edita: es siempre 1,5 × IBC del mes."
      action={(data) => updateBillingSettingsAction(projectId, Object.fromEntries(data))}
    >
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
      description="Respaldo de la sincronización diaria con datos.gov.co: interés bancario corriente (consumo y ordinario) certificado por la Superfinanciera. Es nacional: aplica a todos los proyectos."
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

/** Corrección hacia adelante del IBC de un mes en uso. */
export function CorrectionForm({
  month,
  earliest,
  label,
}: {
  /** Primer día del mes que se corrige. */
  month: string;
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
      action={(data) => recordIbcCorrectionAction({ ...Object.fromEntries(data), month })}
    >
      <TextField label="IBC corregido (% efectivo anual)" name="ratePct" inputMode="decimal" />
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
