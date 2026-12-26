"use client";

import { type FormEvent, useId, useState, useTransition } from "react";
import { CalendarPlus, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import {
  GATE_ANNOUNCEMENT_MAX_DAYS,
  GATE_ANNOUNCEMENT_MAX_ADVANCE_DAYS,
  GATE_NAME_MAX,
  GATE_PRIVACY_HINT,
  GATE_VISIT_KIND_LABELS,
  GATE_VISIT_KINDS,
} from "@/config/gate";

import { cancelAnnouncementAction, createAnnouncementAction } from "./actions";

type Failure = { message: string; fields: Record<string, string> } | null;

function FieldError({ id, error }: { id: string; error: string | undefined }) {
  return error ? (
    <p id={id} className="text-sm text-destructive">
      {error}
    </p>
  ) : null;
}

/**
 * Anunciar una visita: tipo, nombre, placa opcional y una fecha o un rango (la
 * fecha final es opcional). `today` y `maxDay` (días de Bogotá) solo guían el
 * calendario; el servidor vuelve a comprobarlo todo.
 */
export function AnnouncementForm({ today, maxDay }: { today: string; maxDay: string }) {
  const id = useId();
  const [failure, setFailure] = useState<Failure>(null);
  const [done, setDone] = useState(false);
  const [pending, startTransition] = useTransition();

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    setFailure(null);
    setDone(false);
    startTransition(async () => {
      const result = await createAnnouncementAction(data);
      if (result.ok) {
        form.reset();
        setDone(true);
      } else {
        setFailure({ message: result.error, fields: result.fields ?? {} });
      }
    });
  }

  const fields = failure?.fields ?? {};
  const field = (name: string) => ({
    id: `${id}-${name}`,
    name,
    "aria-invalid": name in fields || undefined,
    "aria-describedby": `${id}-${name}-hint ${id}-${name}-error`,
  });
  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate autoComplete="off">
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-kind`}>Tipo</Label>
        <NativeSelect {...field("kind")} defaultValue="">
          <option value="" disabled>
            Elige
          </option>
          {GATE_VISIT_KINDS.map((k) => (
            <option key={k} value={k}>
              {GATE_VISIT_KIND_LABELS[k]}
            </option>
          ))}
        </NativeSelect>
        <FieldError id={`${id}-kind-error`} error={fields.kind} />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-visitorName`}>Nombre de la persona o empresa</Label>
        <Input {...field("visitorName")} maxLength={GATE_NAME_MAX} />
        <p id={`${id}-visitorName-hint`} className="text-xs text-muted-foreground">
          {GATE_PRIVACY_HINT}
        </p>
        <FieldError id={`${id}-visitorName-error`} error={fields.visitorName} />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${id}-plate`}>Placa (opcional)</Label>
        <Input {...field("plate")} maxLength={12} autoCapitalize="characters" />
        <FieldError id={`${id}-plate-error`} error={fields.plate} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-startsOn`}>Fecha</Label>
          <Input {...field("startsOn")} type="date" min={today} max={maxDay} defaultValue={today} />
          <FieldError id={`${id}-startsOn-error`} error={fields.startsOn} />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${id}-endsOn`}>Hasta (opcional)</Label>
          <Input {...field("endsOn")} type="date" min={today} />
          <FieldError id={`${id}-endsOn-error`} error={fields.endsOn} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        Puedes anunciar hasta con {GATE_ANNOUNCEMENT_MAX_ADVANCE_DAYS} días de antelación, por un día o por un rango de hasta{" "}
        {GATE_ANNOUNCEMENT_MAX_DAYS} días.
      </p>
      {failure ? (
        <p role="alert" className="text-sm text-destructive">
          {failure.message}
        </p>
      ) : null}
      {done ? (
        <p role="status" className="text-sm text-primary">
          Listo: la portería verá tu anuncio.
        </p>
      ) : null}
      <Button type="submit" size="lg" disabled={pending}>
        <CalendarPlus /> {pending ? "Guardando…" : "Anunciar visita"}
      </Button>
    </form>
  );
}

/** Cancela un anuncio vigente: no cambia las entradas ya registradas. */
export function CancelAnnouncementButton({ announcementId }: { announcementId: string }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        variant="outline"
        size="sm"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const result = await cancelAnnouncementAction(announcementId);
            setError(result.ok ? null : result.error);
          })
        }
      >
        <X /> {pending ? "Cancelando…" : "Cancelar"}
      </Button>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
