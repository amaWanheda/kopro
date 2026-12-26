"use client";

import { useId, useState, useTransition } from "react";
import { Archive, CalendarPlus, Pause, Pencil, Play } from "lucide-react";

import { FormDialog, SelectField, TextField } from "@/components/admin/form-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import {
  FREQUENCY_MAX,
  FREQUENCY_MIN,
  FREQUENCY_UNIT_LABELS,
  FREQUENCY_UNITS,
  type FrequencyUnit,
  frequencyLabel,
  LEAD_DAYS_MAX,
  LEAD_DAYS_MIN,
  MAINTENANCE_ASSIGNEE_HINT,
  MAINTENANCE_ASSIGNEE_MAX,
  MAINTENANCE_DESCRIPTION_MAX,
  MAINTENANCE_LOCATION_MAX,
  MAINTENANCE_PRIORITIES,
  MAINTENANCE_PRIORITY_LABELS,
  MAINTENANCE_TITLE_MAX,
  type MaintenancePriority,
} from "@/config/maintenance";
import { formatDay } from "@/lib/dates";
import { addDays, isCalendarDay, minIntervalDays, upcomingDates } from "@/lib/maintenance-schedule";

import { changeMaintenancePlanAction, createMaintenancePlanAction, updateMaintenancePlanAction } from "../actions";

export type PlanValues = {
  id: string;
  title: string;
  description: string;
  location: string;
  priority: MaintenancePriority;
  assignee: string | null;
  startOn: string;
  frequencyEvery: number;
  frequencyUnit: FrequencyUnit;
  leadDays: number;
  /** Próxima fecha pendiente del plan. */
  nextOn: string;
  /** Última fecha ya creada: un calendario nuevo empieza después. */
  lastOriginOn: string | null;
};

const PRIORITY_OPTIONS = MAINTENANCE_PRIORITIES.map((p) => ({ value: p, label: MAINTENANCE_PRIORITY_LABELS[p] }));

/**
 * Primera fecha, frecuencia y antelación, con las tres próximas fechas
 * calculadas en el navegador con la misma función del servidor
 * (`maintenance-schedule.ts`), antes de guardar.
 */
function ScheduleFields({ today, plan }: { today: string; plan: PlanValues | null }) {
  const id = useId();
  const [startOn, setStartOn] = useState(plan?.startOn ?? today);
  const [every, setEvery] = useState(String(plan?.frequencyEvery ?? 1));
  const [unit, setUnit] = useState<FrequencyUnit>(plan?.frequencyUnit ?? "month");
  const [lead, setLead] = useState(String(plan?.leadDays ?? 0));

  const n = Number(every);
  const leadDays = Number(lead);
  const validEvery = Number.isInteger(n) && n >= FREQUENCY_MIN && n <= FREQUENCY_MAX;
  const validLead = Number.isInteger(leadDays) && leadDays >= LEAD_DAYS_MIN && leadDays <= LEAD_DAYS_MAX;
  const ready = isCalendarDay(startOn) && validEvery && validLead;
  const schedule = { startOn, every: n, unit };
  // Igual que el servidor: al crear, desde hoy; al editar sin cambiar el calendario, desde la próxima
  // pendiente; con un calendario nuevo, desde hoy y después de la última fecha ya creada.
  const sameCalendar = plan !== null && plan.startOn === startOn && plan.frequencyEvery === n && plan.frequencyUnit === unit;
  const afterLast = plan?.lastOriginOn ? addDays(plan.lastOriginOn, 1) : today;
  const from = plan === null ? today : sameCalendar ? plan.nextOn : afterLast > today ? afterLast : today;
  const dates = ready ? upcomingDates(schedule, from, 3) : [];
  const leadTooLong = validEvery && validLead && leadDays >= minIntervalDays(n, unit);

  return (
    <>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-start`}>Primera fecha</Label>
        <Input id={`${id}-start`} name="startOn" type="date" value={startOn} onChange={(e) => setStartOn(e.target.value)} />
      </div>
      <div className="grid grid-cols-[6rem_1fr] gap-3">
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-every`}>Cada</Label>
          <Input
            id={`${id}-every`}
            name="every"
            type="number"
            inputMode="numeric"
            min={FREQUENCY_MIN}
            max={FREQUENCY_MAX}
            value={every}
            onChange={(e) => setEvery(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-unit`}>Unidad</Label>
          <NativeSelect id={`${id}-unit`} name="unit" value={unit} onChange={(e) => setUnit(e.target.value as FrequencyUnit)}>
            {FREQUENCY_UNITS.map((u) => (
              <option key={u} value={u}>
                {FREQUENCY_UNIT_LABELS[u].many}
              </option>
            ))}
          </NativeSelect>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-lead`}>Días de antelación</Label>
        <Input
          id={`${id}-lead`}
          name="leadDays"
          type="number"
          inputMode="numeric"
          min={LEAD_DAYS_MIN}
          max={LEAD_DAYS_MAX}
          value={lead}
          onChange={(e) => setLead(e.target.value)}
          aria-describedby={`${id}-lead-hint`}
        />
        <p id={`${id}-lead-hint`} className="text-xs text-muted-foreground">
          La orden se crea estos días antes de cada fecha (de {LEAD_DAYS_MIN} a {LEAD_DAYS_MAX}, y menos que la frecuencia).
        </p>
      </div>
      <div role="note" aria-label="Próximas fechas" className="rounded-xl bg-sky p-3 text-sm text-sky-ink" data-testid="plan-preview">
        {ready && !leadTooLong ? (
          <>
            <p className="font-semibold">{frequencyLabel(n, unit)} · próximas fechas:</p>
            <ul className="mt-1 list-disc pl-5">
              {dates.map((d) => (
                <li key={d}>
                  {formatDay(d)}
                  {leadDays > 0 ? ` (la orden se crea el ${formatDay(addDays(d, -leadDays))})` : ""}
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>{leadTooLong ? "La antelación debe ser menor que la frecuencia." : "Completa la primera fecha y la frecuencia para ver las próximas fechas."}</p>
        )}
      </div>
    </>
  );
}

function DescriptionField({ defaultValue }: { defaultValue: string }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>Descripción</Label>
      <Textarea id={id} name="description" maxLength={MAINTENANCE_DESCRIPTION_MAX} rows={4} defaultValue={defaultValue} />
    </div>
  );
}

/** Crear (sin `plan`) o editar un plan. Los cambios no afectan a las órdenes ya creadas. */
export function PlanDialog({ projectId, today, plan }: { projectId: string; today: string; plan: PlanValues | null }) {
  return (
    <FormDialog
      trigger={
        plan ? (
          <Button variant="outline" size="sm">
            <Pencil /> Editar
          </Button>
        ) : (
          <Button>
            <CalendarPlus /> Nuevo plan
          </Button>
        )
      }
      title={plan ? "Editar plan" : "Nuevo plan de mantenimiento"}
      description={plan ? "Los cambios no afectan a las órdenes ya creadas." : "Cada día, a las 5:00, se crean las órdenes que toquen."}
      action={(data) => (plan ? updateMaintenancePlanAction(projectId, plan.id, data) : createMaintenancePlanAction(projectId, data))}
    >
      <TextField label="Título" name="title" maxLength={MAINTENANCE_TITLE_MAX} defaultValue={plan?.title ?? ""} />
      <DescriptionField defaultValue={plan?.description ?? ""} />
      <TextField label="Lugar" name="location" maxLength={MAINTENANCE_LOCATION_MAX} defaultValue={plan?.location ?? ""} />
      <SelectField label="Prioridad" name="priority" options={PRIORITY_OPTIONS} defaultValue={plan?.priority ?? "medium"} />
      <TextField
        label="Encargado (opcional)"
        name="assignee"
        maxLength={MAINTENANCE_ASSIGNEE_MAX}
        defaultValue={plan?.assignee ?? ""}
        hint={MAINTENANCE_ASSIGNEE_HINT}
      />
      <ScheduleFields today={today} plan={plan} />
    </FormDialog>
  );
}

/** Pausar, reanudar o archivar (archivar pide confirmación: no se deshace). */
export function PlanStatusButtons({ projectId, planId, status }: { projectId: string; planId: string; status: "active" | "paused" }) {
  const [pending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = (event: "pause" | "resume" | "archive") =>
    startTransition(async () => {
      const response = await changeMaintenancePlanAction(projectId, planId, event);
      setError(response.ok ? null : response.error);
      if (response.ok) setConfirming(false);
    });
  return (
    <div className="flex flex-wrap items-center gap-2">
      {status === "active" ? (
        <Button variant="outline" size="sm" disabled={pending} onClick={() => run("pause")}>
          <Pause /> Pausar
        </Button>
      ) : (
        <Button variant="outline" size="sm" disabled={pending} onClick={() => run("resume")}>
          <Play /> Reanudar
        </Button>
      )}
      {confirming ? (
        <span role="group" aria-label="Confirmar archivo" className="flex flex-wrap items-center gap-2 text-sm">
          Un plan archivado ya no crea órdenes ni cambia.
          <Button variant="ghost" size="sm" disabled={pending} onClick={() => setConfirming(false)}>
            Volver
          </Button>
          <Button size="sm" disabled={pending} onClick={() => run("archive")}>
            Sí, archivar
          </Button>
        </span>
      ) : (
        <Button variant="outline" size="sm" disabled={pending} onClick={() => setConfirming(true)}>
          <Archive /> Archivar
        </Button>
      )}
      {error ? (
        <p role="alert" className="w-full text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
