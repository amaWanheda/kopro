"use client";

import { useId, useState, useTransition, type ReactNode } from "react";
import {
  Ban,
  Check,
  CirclePause,
  CirclePlay,
  HandCoins,
  Pencil,
  Plus,
  Wrench,
  X,
} from "lucide-react";

import {
  FormDialog,
  SelectField,
  TextField,
} from "@/components/admin/form-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { ActionResult } from "@/lib/action-result";
import { WEEKDAYS } from "@/lib/validation/reservations";
import { REFUND_METHOD_LABELS } from "@/config/reservations";

import {
  approveReservationAction,
  createClosureAction,
  createZoneAction,
  endClosureAction,
  recordReservationRefundAction,
  rejectOrCancelReservationAction,
  reviewClosureAction,
  setZoneStatusAction,
  updateZoneAction,
} from "./actions";

/** Datos de una zona para el formulario (horas como `HH:MM`). */
export type ZoneFormValues = {
  id: string;
  name: string;
  description: string;
  rules: string;
  capacity: number;
  minDurationMinutes: number;
  maxDurationMinutes: number;
  bufferMinutes: number;
  minAdvanceHours: number;
  maxAdvanceDays: number;
  maxFuturePerLot: number;
  cancelHoursBefore: number;
  requiresApproval: boolean;
  allowDelinquent: boolean;
  price: number;
  hours: { weekday: number; opens: string; closes: string }[];
};

function TextAreaField({
  label,
  name,
  defaultValue,
  maxLength,
}: {
  label: string;
  name: string;
  defaultValue?: string;
  maxLength: number;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Textarea
        id={id}
        name={name}
        defaultValue={defaultValue}
        maxLength={maxLength}
        rows={3}
      />
    </div>
  );
}

function CheckField({
  label,
  name,
  defaultChecked,
  hint,
}: {
  label: string;
  name: string;
  defaultChecked: boolean;
  hint?: string;
}) {
  return (
    <label className="flex items-start gap-2 text-sm max-lg:min-h-11">
      <input
        type="checkbox"
        name={name}
        defaultChecked={defaultChecked}
        className="mt-0.5 size-4 shrink-0 accent-primary"
      />
      <span>
        <span className="font-medium">{label}</span>
        {hint ? (
          <span className="block text-xs text-muted-foreground">{hint}</span>
        ) : null}
      </span>
    </label>
  );
}

/** Horario por día: abierto con apertura y cierre, o cerrado. El cierre puede ser al día siguiente. */
function HoursFields({ hours }: { hours: ZoneFormValues["hours"] | null }) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">Horario</legend>
      <p className="text-xs text-muted-foreground">
        Si el cierre es menor que la apertura, la zona cierra al día siguiente
        (por ejemplo, de 14:00 a 02:00).
      </p>
      {WEEKDAYS.map(({ value, label }) => {
        const day = hours
          ? hours.find((h) => h.weekday === value)
          : { weekday: value, opens: "08:00", closes: "22:00" };
        return (
          <div
            key={value}
            className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-2 text-sm"
          >
            <label className="flex min-w-0 items-center gap-2 max-lg:min-h-11">
              <input
                type="checkbox"
                name={`open_${value}`}
                defaultChecked={day !== undefined}
                className="size-4 shrink-0 accent-primary"
              />
              <span className="truncate">{label}</span>
            </label>
            <input
              type="time"
              name={`opens_${value}`}
              defaultValue={day?.opens ?? "08:00"}
              aria-label={`Apertura del ${label.toLowerCase()}`}
              className="h-10 w-[6.5rem] rounded-xl border border-input bg-card px-2"
            />
            <input
              type="time"
              name={`closes_${value}`}
              defaultValue={day?.closes ?? "22:00"}
              aria-label={`Cierre del ${label.toLowerCase()}`}
              className="h-10 w-[6.5rem] rounded-xl border border-input bg-card px-2"
            />
          </div>
        );
      })}
    </fieldset>
  );
}

function ZoneFields({ zone }: { zone: ZoneFormValues | null }) {
  return (
    <>
      <TextField
        label="Nombre"
        name="name"
        maxLength={80}
        defaultValue={zone?.name}
      />
      <TextAreaField
        label="Descripción"
        name="description"
        maxLength={1000}
        defaultValue={zone?.description}
      />
      <TextAreaField
        label="Reglas de uso"
        name="rules"
        maxLength={3000}
        defaultValue={zone?.rules}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          label="Capacidad (personas)"
          name="capacity"
          type="number"
          min={1}
          inputMode="numeric"
          defaultValue={zone?.capacity ?? 20}
        />
        <TextField
          label="Costo por reserva (pesos)"
          name="price"
          inputMode="numeric"
          defaultValue={zone ? zone.price.toLocaleString("es-CO") : "0"}
          hint="0 si es gratis. IVA incluido; el residente paga por PSE para reservar. Cambiarlo no afecta las reservas ya hechas."
        />
        <TextField
          label="Duración mínima (minutos)"
          name="minDurationMinutes"
          type="number"
          min={15}
          inputMode="numeric"
          defaultValue={zone?.minDurationMinutes ?? 60}
        />
        <TextField
          label="Duración máxima (minutos)"
          name="maxDurationMinutes"
          type="number"
          min={15}
          inputMode="numeric"
          defaultValue={zone?.maxDurationMinutes ?? 240}
        />
        <TextField
          label="Tiempo libre entre reservas (minutos)"
          name="bufferMinutes"
          type="number"
          min={0}
          inputMode="numeric"
          defaultValue={zone?.bufferMinutes ?? 0}
        />
        <TextField
          label="Máximo de reservas futuras por lote"
          name="maxFuturePerLot"
          type="number"
          min={1}
          inputMode="numeric"
          defaultValue={zone?.maxFuturePerLot ?? 2}
        />
        <TextField
          label="Anticipación mínima (horas)"
          name="minAdvanceHours"
          type="number"
          min={0}
          inputMode="numeric"
          defaultValue={zone?.minAdvanceHours ?? 24}
        />
        <TextField
          label="Anticipación máxima (días)"
          name="maxAdvanceDays"
          type="number"
          min={1}
          inputMode="numeric"
          defaultValue={zone?.maxAdvanceDays ?? 60}
        />
        <TextField
          label="Cancelar hasta (horas antes)"
          name="cancelHoursBefore"
          type="number"
          min={0}
          inputMode="numeric"
          defaultValue={zone?.cancelHoursBefore ?? 24}
        />
      </div>
      <CheckField
        label="Requiere aprobación de la administración"
        name="requiresApproval"
        defaultChecked={zone?.requiresApproval ?? false}
        hint="Si no, la reserva queda confirmada al momento."
      />
      <CheckField
        label="Permitir reservar a lotes en mora"
        name="allowDelinquent"
        defaultChecked={zone?.allowDelinquent ?? false}
      />
      <HoursFields hours={zone ? zone.hours : null} />
    </>
  );
}

export function ZoneForm({
  projectId,
  zone,
}: {
  projectId: string;
  zone: ZoneFormValues | null;
}) {
  return (
    <FormDialog
      trigger={
        zone ? (
          <Button variant="outline" size="sm">
            <Pencil /> Editar
          </Button>
        ) : (
          <Button>
            <Plus /> Nueva zona
          </Button>
        )
      }
      title={zone ? `Editar ${zone.name}` : "Nueva zona"}
      description={
        zone
          ? "Los cambios no afectan las reservas ya hechas."
          : "Todas las condiciones se pueden cambiar después."
      }
      action={(data) =>
        zone
          ? updateZoneAction(projectId, zone.id, data)
          : createZoneAction(projectId, data)
      }
    >
      <ZoneFields zone={zone} />
    </FormDialog>
  );
}

/** Botón que ejecuta una acción sin formulario y muestra el error, si lo hay. */
function ActionButton({
  children,
  run,
  variant = "outline",
}: {
  children: ReactNode;
  run: () => Promise<ActionResult>;
  variant?: "outline" | "default";
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="flex flex-col items-start gap-1">
      <Button
        variant={variant}
        size="sm"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setError(null);
            const result = await run();
            if (!result.ok) setError(result.error);
          })
        }
      >
        {children}
      </Button>
      {error ? (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      ) : null}
    </span>
  );
}

export function ZoneStatusButton({
  projectId,
  zoneId,
  active,
}: {
  projectId: string;
  zoneId: string;
  active: boolean;
}) {
  return (
    <ActionButton run={() => setZoneStatusAction(projectId, zoneId, !active)}>
      {active ? (
        <>
          <CirclePause /> Desactivar
        </>
      ) : (
        <>
          <CirclePlay /> Activar
        </>
      )}
    </ActionButton>
  );
}

/** Cierre por mantenimiento: si se cruza con reservas, las enumera y pide confirmar antes de cancelarlas. */
export function ClosureForm({
  projectId,
  zoneId,
  zoneName,
}: {
  projectId: string;
  zoneId: string;
  zoneName: string;
}) {
  return (
    <FormDialog
      trigger={
        <Button variant="outline" size="sm">
          <Wrench /> Mantenimiento
        </Button>
      }
      title={`Cerrar ${zoneName} por mantenimiento`}
      description="Los residentes verán el motivo y hasta cuándo. Las reservas que se crucen con el cierre se cancelan con ese motivo."
      submitLabel="Cerrar zona"
      review={(data) => reviewClosureAction(projectId, data)}
      action={(data, accepted) =>
        createClosureAction(projectId, data, accepted)
      }
    >
      <input type="hidden" name="zoneId" value={zoneId} />
      <TextField label="Desde" name="startsAt" type="datetime-local" />
      <TextField label="Hasta" name="endsAt" type="datetime-local" />
      <TextAreaField
        label="Motivo (lo ven los residentes)"
        name="reason"
        maxLength={500}
      />
    </FormDialog>
  );
}

export function EndClosureButton({
  projectId,
  closureId,
}: {
  projectId: string;
  closureId: string;
}) {
  return (
    <ActionButton run={() => endClosureAction(projectId, closureId)}>
      <X /> Terminar ahora
    </ActionButton>
  );
}

export function ApproveButton({
  projectId,
  reservationId,
}: {
  projectId: string;
  reservationId: string;
}) {
  return (
    <ActionButton
      variant="default"
      run={() => approveReservationAction(projectId, reservationId)}
    >
      <Check /> Aprobar
    </ActionButton>
  );
}

/** Rechazar una pendiente o cancelar una reserva: con motivo obligatorio que ve el residente. */
export function ReasonButton({
  projectId,
  reservationId,
  decision,
  refundText,
}: {
  projectId: string;
  reservationId: string;
  decision: "reject" | "cancel";
  /** Reserva pagada: al cancelarla se devuelve todo, sin importar el plazo. */
  refundText?: string;
}) {
  const reject = decision === "reject";
  return (
    <FormDialog
      trigger={
        <Button variant="outline" size="sm">
          <Ban /> {reject ? "Rechazar" : "Cancelar"}
        </Button>
      }
      title={reject ? "Rechazar la reserva" : "Cancelar la reserva"}
      description={
        refundText
          ? `El residente verá este motivo. Se le devolverá todo (${refundText}): queda como devolución pendiente.`
          : "El residente verá este motivo."
      }
      submitLabel={reject ? "Rechazar" : "Cancelar reserva"}
      action={(data) =>
        rejectOrCancelReservationAction(
          projectId,
          reservationId,
          decision,
          data,
        )
      }
    >
      <TextAreaField label="Motivo" name="reason" maxLength={500} />
    </FormDialog>
  );
}

/** Registra una devolución hecha fuera de Kopro: fecha (no futura ni anterior al pago), medio y referencia. */
export function RecordRefundButton({
  projectId,
  refundId,
  amountText,
  paidOn,
  today,
}: {
  projectId: string;
  refundId: string;
  amountText: string;
  paidOn: string;
  today: string;
}) {
  return (
    <FormDialog
      trigger={
        <Button size="sm">
          <HandCoins /> Registrar devolución
        </Button>
      }
      title="Registrar devolución"
      description={`Devolución de ${amountText}, hecha fuera de Kopro. Al registrarla se cierra la alerta y se emite la nota crédito por el total de la factura.`}
      submitLabel="Registrar"
      action={(data) => {
        data.set("refundId", refundId);
        return recordReservationRefundAction(projectId, data);
      }}
    >
      <TextField
        label="Fecha de la devolución"
        name="refundedOn"
        type="date"
        min={paidOn}
        max={today}
        defaultValue={today}
      />
      <SelectField
        label="Medio"
        name="method"
        placeholder="Elige el medio"
        options={Object.entries(REFUND_METHOD_LABELS).map(([value, label]) => ({
          value,
          label,
        }))}
      />
      <TextField
        label="Referencia (opcional)"
        name="reference"
        maxLength={100}
      />
    </FormDialog>
  );
}
