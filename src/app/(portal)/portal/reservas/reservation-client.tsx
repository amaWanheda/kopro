"use client";

import { useId, useState, useTransition } from "react";
import { CalendarCheck, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";

import { cancelReservationAction, createReservationAction } from "./actions";

/** Hora de inicio que ofrece el portal: día y hora en Bogotá, con las duraciones posibles. */
export type StartOption = { day: string; time: string; label: string; durations: { minutes: number; label: string }[] };

/** Formulario de reserva: el calendario es solo una ayuda; el servidor vuelve a comprobarlo todo. */
export function ReservationForm({ zoneId, options, capacity }: { zoneId: string; options: StartOption[]; capacity: number }) {
  const id = useId();
  const [startIndex, setStartIndex] = useState(0);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: true; message: string } | { ok: false; message: string } | null>(null);
  const start = options[startIndex];
  if (!start) return null;

  return (
    <form
      className="flex flex-col gap-4"
      aria-label="Reservar"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        setResult(null);
        startTransition(async () => {
          const response = await createReservationAction(data);
          setResult(
            response.ok
              ? {
                  ok: true,
                  message:
                    response.data.status === "pending"
                      ? "Reserva registrada. Queda pendiente hasta que la administración la apruebe."
                      : "Reserva confirmada.",
                }
              : { ok: false, message: response.error },
          );
        });
      }}
    >
      <input type="hidden" name="zoneId" value={zoneId} />
      <input type="hidden" name="day" value={start.day} />
      <input type="hidden" name="start" value={start.time} />
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-start`}>Hora de inicio</Label>
          <NativeSelect id={`${id}-start`} value={String(startIndex)} onChange={(e) => setStartIndex(Number(e.target.value))}>
            {options.map((o, i) => (
              <option key={`${o.day}-${o.time}`} value={i}>
                {o.label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-duration`}>Duración</Label>
          <NativeSelect id={`${id}-duration`} name="durationMinutes" key={startIndex} defaultValue={String(start.durations[0]?.minutes ?? "")}>
            {start.durations.map((d) => (
              <option key={d.minutes} value={d.minutes}>
                {d.label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-attendees`}>Personas</Label>
          <Input id={`${id}-attendees`} name="attendees" type="number" inputMode="numeric" min={1} max={capacity} defaultValue={1} />
        </div>
      </div>
      <Button type="submit" disabled={pending} className="self-start">
        <CalendarCheck /> {pending ? "Reservando…" : "Reservar"}
      </Button>
      {result ? (
        <p role={result.ok ? "status" : "alert"} className={result.ok ? "text-sm" : "text-sm text-destructive"} data-testid="reservation-result">
          {result.message}
        </p>
      ) : null}
    </form>
  );
}

export function CancelReservationButton({ reservationId }: { reservationId: string }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="flex flex-col items-start gap-1">
      <Button
        variant="outline"
        size="sm"
        disabled={pending}
        onClick={() => {
          if (!window.confirm("¿Cancelar esta reserva?")) return;
          startTransition(async () => {
            setError(null);
            const result = await cancelReservationAction(reservationId);
            if (!result.ok) setError(result.error);
          });
        }}
      >
        <X /> {pending ? "Cancelando…" : "Cancelar"}
      </Button>
      {error ? (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      ) : null}
    </span>
  );
}
