"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useId, useState, useTransition } from "react";
import { Ban, CheckCheck, ClipboardPlus, Pencil, Play, Send, Sparkles } from "lucide-react";

import { FormDialog, SelectField, TextField } from "@/components/admin/form-dialog";
import { type PickedPhoto, PhotoPicker } from "@/components/photos/photo-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import {
  MAINTENANCE_ASSIGNEE_HINT,
  MAINTENANCE_ASSIGNEE_MAX,
  MAINTENANCE_DESCRIPTION_MAX,
  MAINTENANCE_LOCATION_MAX,
  MAINTENANCE_MAX_PHOTOS,
  MAINTENANCE_NOTE_MAX,
  MAINTENANCE_PRIORITIES,
  MAINTENANCE_PRIORITY_LABELS,
  MAINTENANCE_REASON_MAX,
  MAINTENANCE_TITLE_MAX,
  MAINTENANCE_WORK_DONE_MAX,
  type MaintenancePriority,
} from "@/config/maintenance";

import {
  addMaintenanceNoteAction,
  cancelMaintenanceOrderAction,
  createMaintenanceOrderAction,
  finishMaintenanceOrderAction,
  generateTodayMaintenanceAction,
  startMaintenanceOrderAction,
  updateMaintenanceOrderAction,
} from "./actions";

type Failure = { message: string; fields: Record<string, string> } | null;

function FieldError({ error }: { error: string | undefined }) {
  return error ? <p className="text-sm text-destructive">{error}</p> : null;
}

/** Textarea con su etiqueta, para los formularios de esta sección. */
function TextAreaField({
  label,
  name,
  max,
  defaultValue,
  rows = 4,
  error,
  hint,
}: {
  label: string;
  name: string;
  max: number;
  defaultValue?: string;
  rows?: number;
  error?: string | undefined;
  hint?: string;
}) {
  const id = useId();
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Textarea id={id} name={name} maxLength={max} rows={rows} defaultValue={defaultValue} aria-invalid={error ? true : undefined} />
      <p className="text-xs text-muted-foreground">{hint ?? `Máximo ${max.toLocaleString("es-CO")} caracteres.`}</p>
      <FieldError error={error} />
    </div>
  );
}

const PRIORITY_OPTIONS = MAINTENANCE_PRIORITIES.map((p) => ({ value: p, label: MAINTENANCE_PRIORITY_LABELS[p] }));

export type OrderValues = {
  title: string;
  description: string;
  location: string;
  priority: MaintenancePriority;
  assignee: string | null;
  dueOn: string | null;
};

/**
 * Nueva orden correctiva, en su propia página (cómoda en el celular, con
 * fotos). `pqr`: la PQR de la que nace; la orden solo la enlaza.
 */
export function CreateOrderForm({ projectId, pqr }: { projectId: string; pqr: { id: string; number: number } | null }) {
  const router = useRouter();
  const id = useId();
  const [photos, setPhotos] = useState<PickedPhoto[]>([]);
  const [failure, setFailure] = useState<Failure>(null);
  const [pending, startTransition] = useTransition();

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const data = new FormData();
    for (const name of ["title", "description", "location", "priority", "assignee", "dueOn"]) data.set(name, String(form.get(name) ?? ""));
    for (const p of photos) data.append("photos", p.file);
    setFailure(null);
    startTransition(async () => {
      const result = await createMaintenanceOrderAction(projectId, pqr?.id ?? null, data);
      if (result.ok) router.push(`/admin/mantenimiento/${result.data.id}`);
      else setFailure({ message: result.error, fields: result.fields ?? {} });
    });
  }

  const fields = failure?.fields ?? {};
  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4" aria-label="Nueva orden de trabajo">
      {pqr ? (
        <p role="note" className="rounded-xl bg-sky p-3 text-sm text-sky-ink" data-testid="maintenance-from-pqr">
          Esta orden quedará vinculada a la PQR-{pqr.number}. La PQR no cambia de estado y el residente no verá la orden.
        </p>
      ) : null}
      <div className="grid gap-2">
        <Label htmlFor={`${id}-title`}>Título</Label>
        <Input id={`${id}-title`} name="title" maxLength={MAINTENANCE_TITLE_MAX} autoComplete="off" aria-invalid={"title" in fields || undefined} />
        <FieldError error={fields.title} />
      </div>
      <TextAreaField label="Descripción" name="description" max={MAINTENANCE_DESCRIPTION_MAX} rows={5} error={fields.description} />
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor={`${id}-location`}>Lugar</Label>
          <Input id={`${id}-location`} name="location" maxLength={MAINTENANCE_LOCATION_MAX} autoComplete="off" aria-invalid={"location" in fields || undefined} />
          <FieldError error={fields.location} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor={`${id}-priority`}>Prioridad</Label>
          <NativeSelect id={`${id}-priority`} name="priority" defaultValue="medium">
            {PRIORITY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </NativeSelect>
          <FieldError error={fields.priority} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor={`${id}-assignee`}>Encargado (opcional)</Label>
          <Input id={`${id}-assignee`} name="assignee" maxLength={MAINTENANCE_ASSIGNEE_MAX} autoComplete="off" aria-describedby={`${id}-assignee-hint`} />
          <p id={`${id}-assignee-hint`} className="text-xs text-muted-foreground">
            {MAINTENANCE_ASSIGNEE_HINT}
          </p>
          <FieldError error={fields.assignee} />
        </div>
        <div className="grid gap-2">
          <Label htmlFor={`${id}-due`}>Fecha prevista (opcional)</Label>
          <Input id={`${id}-due`} name="dueOn" type="date" />
          <FieldError error={fields.dueOn} />
        </div>
      </div>
      <PhotoPicker
        id={`${id}-photos`}
        label="Fotos de antes (opcional)"
        hint={`Hasta ${MAINTENANCE_MAX_PHOTOS} fotos. Las de después se agregan al terminar la orden.`}
        max={MAINTENANCE_MAX_PHOTOS}
        photos={photos}
        onChange={setPhotos}
        error={fields.photos}
      />
      {failure ? (
        <p role="alert" className="text-sm text-destructive">
          {failure.message}
        </p>
      ) : null}
      <Button type="submit" className="self-start" disabled={pending}>
        <ClipboardPlus /> {pending ? "Creando…" : "Crear orden"}
      </Button>
    </form>
  );
}

/** Editar los datos de una orden abierta (sin fotos: las de antes solo al crearla). */
export function EditOrderDialog({ projectId, orderId, values, preventive }: { projectId: string; orderId: string; values: OrderValues; preventive: boolean }) {
  return (
    <FormDialog
      trigger={
        <Button variant="outline">
          <Pencil /> Editar
        </Button>
      }
      title="Editar orden"
      description={preventive ? "Mover la fecha prevista no cambia la fecha del plan de la que nació." : undefined}
      action={(data) => updateMaintenanceOrderAction(projectId, orderId, data)}
    >
      <TextField label="Título" name="title" maxLength={MAINTENANCE_TITLE_MAX} defaultValue={values.title} />
      <EditTextArea label="Descripción" name="description" max={MAINTENANCE_DESCRIPTION_MAX} defaultValue={values.description} />
      <TextField label="Lugar" name="location" maxLength={MAINTENANCE_LOCATION_MAX} defaultValue={values.location} />
      <SelectField label="Prioridad" name="priority" options={PRIORITY_OPTIONS} defaultValue={values.priority} />
      <TextField label="Encargado (opcional)" name="assignee" maxLength={MAINTENANCE_ASSIGNEE_MAX} defaultValue={values.assignee ?? ""} hint={MAINTENANCE_ASSIGNEE_HINT} />
      <TextField
        label={preventive ? "Fecha prevista" : "Fecha prevista (opcional)"}
        name="dueOn"
        type="date"
        defaultValue={values.dueOn ?? ""}
      />
    </FormDialog>
  );
}

function EditTextArea({ label, name, max, defaultValue }: { label: string; name: string; max: number; defaultValue: string }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Textarea id={id} name={name} maxLength={max} rows={4} defaultValue={defaultValue} />
    </div>
  );
}

function useResult() {
  const [result, setResult] = useState<{ ok: true } | { ok: false; error: string } | null>(null);
  const error = result && !result.ok ? (
    <p role="alert" className="text-sm text-destructive">
      {result.error}
    </p>
  ) : null;
  return { result, setResult, error };
}

/** «Empezar»: pendiente → en curso. */
export function StartOrderButton({ projectId, orderId }: { projectId: string; orderId: string }) {
  const [pending, startTransition] = useTransition();
  const { setResult, error } = useResult();
  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        variant="outline"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const response = await startMaintenanceOrderAction(projectId, orderId);
            setResult(response.ok ? { ok: true } : { ok: false, error: response.error });
          })
        }
      >
        <Play /> {pending ? "Guardando…" : "Empezar"}
      </Button>
      {error}
    </div>
  );
}

/** Cancelar: con un motivo. No se reabre. */
export function CancelOrderDialog({ projectId, orderId }: { projectId: string; orderId: string }) {
  return (
    <FormDialog
      trigger={
        <Button variant="outline">
          <Ban /> Cancelar orden
        </Button>
      }
      title="Cancelar orden"
      description="Una orden cancelada no cambia ni se reabre. Si hace falta, crea otra."
      submitLabel="Cancelar orden"
      action={(data) => cancelMaintenanceOrderAction(projectId, orderId, data)}
    >
      <EditTextArea label="Motivo" name="reason" max={MAINTENANCE_REASON_MAX} defaultValue="" />
    </FormDialog>
  );
}

/** Terminar: qué se hizo, cuándo (hoy o antes) y hasta 3 fotos de después. */
export function FinishOrderForm({ projectId, orderId, today }: { projectId: string; orderId: string; today: string }) {
  const id = useId();
  const [photos, setPhotos] = useState<PickedPhoto[]>([]);
  const [failure, setFailure] = useState<Failure>(null);
  const [pending, startTransition] = useTransition();

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const data = new FormData();
    data.set("workDone", String(form.get("workDone") ?? ""));
    data.set("doneOn", String(form.get("doneOn") ?? ""));
    for (const p of photos) data.append("photos", p.file);
    setFailure(null);
    startTransition(async () => {
      const result = await finishMaintenanceOrderAction(projectId, orderId, data);
      if (result.ok) setPhotos([]);
      else setFailure({ message: result.error, fields: result.fields ?? {} });
    });
  }

  const fields = failure?.fields ?? {};
  return (
    <form onSubmit={handleSubmit} noValidate aria-label="Terminar orden" className="flex flex-col gap-4 rounded-2xl border border-primary/40 bg-mint/30 p-4">
      <h2 className="font-semibold">Terminar orden</h2>
      <TextAreaField label="Qué se hizo" name="workDone" max={MAINTENANCE_WORK_DONE_MAX} error={fields.workDone} />
      <div className="grid gap-2 sm:max-w-xs">
        <Label htmlFor={`${id}-done`}>Fecha en que se hizo</Label>
        <Input id={`${id}-done`} name="doneOn" type="date" max={today} defaultValue={today} aria-invalid={"doneOn" in fields || undefined} />
        <FieldError error={fields.doneOn} />
      </div>
      <PhotoPicker
        id={`${id}-photos`}
        label="Fotos de después (opcional)"
        hint={`Hasta ${MAINTENANCE_MAX_PHOTOS} fotos.`}
        max={MAINTENANCE_MAX_PHOTOS}
        photos={photos}
        onChange={setPhotos}
        error={fields.photos}
      />
      {failure ? (
        <p role="alert" className="text-sm text-destructive">
          {failure.message}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">Una orden terminada no cambia ni se reabre.</p>
      <Button type="submit" className="self-start" disabled={pending}>
        <CheckCheck /> {pending ? "Guardando…" : "Terminar orden"}
      </Button>
    </form>
  );
}

/** Nota de avance. No se edita ni se borra. */
export function NoteComposer({ projectId, orderId }: { projectId: string; orderId: string }) {
  const id = useId();
  const [body, setBody] = useState("");
  const [pending, startTransition] = useTransition();
  const { result, setResult, error } = useResult();
  return (
    <form
      noValidate
      aria-label="Agregar nota"
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData();
        data.set("body", body);
        startTransition(async () => {
          const response = await addMaintenanceNoteAction(projectId, orderId, data);
          if (response.ok) {
            setBody("");
            setResult({ ok: true });
          } else {
            setResult({ ok: false, error: response.error });
          }
        });
      }}
    >
      <Label htmlFor={`${id}-body`}>Nota de avance</Label>
      <Textarea id={`${id}-body`} value={body} onChange={(e) => setBody(e.target.value)} maxLength={MAINTENANCE_NOTE_MAX} rows={3} />
      <p className="text-xs text-muted-foreground">No se puede editar ni borrar después.</p>
      <Button type="submit" className="self-start" disabled={pending || body.trim() === ""}>
        <Send /> {pending ? "Guardando…" : "Agregar nota"}
      </Button>
      {result?.ok ? (
        <p role="status" className="text-sm">
          Nota guardada.
        </p>
      ) : null}
      {error}
    </form>
  );
}

/** Solo en la vista previa local: crea ya las órdenes de hoy de los planes del proyecto. */
export function GenerateTodayButton({ projectId }: { projectId: string }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        variant="outline"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const response = await generateTodayMaintenanceAction(projectId);
            setMessage(
              response.ok
                ? `${response.data.created.toLocaleString("es-CO")} órdenes creadas${response.data.failed ? ` · ${response.data.failed} planes con error` : ""}.`
                : response.error,
            );
          })
        }
      >
        <Sparkles /> {pending ? "Creando…" : "Crear órdenes de hoy"}
      </Button>
      {message ? (
        <p role="status" className="text-xs text-muted-foreground">
          {message}
        </p>
      ) : null}
    </div>
  );
}
