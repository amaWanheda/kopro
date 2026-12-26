"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { CalendarCheck, CreditCard, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";

import {
  cancelReservationAction,
  createReservationAction,
  payReservationAction,
} from "./actions";

type Checkout = { action: string; fields: { name: string; value: string }[] };

/** Formulario oculto que lleva a Wompi (GET, como en su documentación) en cuanto hay checkout firmado. */
function WompiRedirect({ checkout }: { checkout: Checkout | null }) {
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (checkout) formRef.current?.submit();
  }, [checkout]);
  if (!checkout) return null;
  return (
    <form ref={formRef} action={checkout.action} method="GET" hidden>
      {checkout.fields.map((f) => (
        <input key={f.name} type="hidden" name={f.name} value={f.value} />
      ))}
    </form>
  );
}

/** Hora de inicio que ofrece el portal: día y hora en Bogotá, con las duraciones posibles. */
export type StartOption = {
  day: string;
  time: string;
  label: string;
  durations: { minutes: number; label: string }[];
  /** Hasta cuándo se puede cancelar con devolución si se reserva a esa hora (texto ya formateado). */
  cancelUntil: string;
};

/** Formulario de reserva: el calendario es solo una ayuda; el servidor vuelve a comprobarlo todo. */
export function ReservationForm({
  zoneId,
  options,
  capacity,
  paid,
}: {
  zoneId: string;
  options: StartOption[];
  capacity: number;
  /** Zona con costo: el botón dice «Reservar y pagar». */
  paid: boolean;
}) {
  const id = useId();
  const [startIndex, setStartIndex] = useState(0);
  const [pending, startTransition] = useTransition();
  const [checkout, setCheckout] = useState<Checkout | null>(null);
  const [result, setResult] = useState<
    { ok: true; message: string } | { ok: false; message: string } | null
  >(null);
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
          if (!response.ok) {
            setResult({ ok: false, message: response.error });
            return;
          }
          const { status } = response.data;
          setResult({
            ok: true,
            message:
              status === "pending"
                ? paid
                  ? "Solicitud registrada. Cuando la administración la apruebe, tendrás un plazo para pagarla."
                  : "Reserva registrada. Queda pendiente hasta que la administración la apruebe."
                : status === "awaiting_payment"
                  ? response.data.checkout
                    ? "Horario apartado. Te llevamos a Wompi para pagar…"
                    : "Horario apartado. Págalo desde «Mis reservas» antes de que venza."
                  : "Reserva confirmada.",
          });
          if (response.data.checkout) setCheckout(response.data.checkout);
        });
      }}
    >
      <input type="hidden" name="zoneId" value={zoneId} />
      <input type="hidden" name="day" value={start.day} />
      <input type="hidden" name="start" value={start.time} />
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-start`}>Hora de inicio</Label>
          <NativeSelect
            id={`${id}-start`}
            value={String(startIndex)}
            onChange={(e) => setStartIndex(Number(e.target.value))}
          >
            {options.map((o, i) => (
              <option key={`${o.day}-${o.time}`} value={i}>
                {o.label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-duration`}>Duración</Label>
          <NativeSelect
            id={`${id}-duration`}
            name="durationMinutes"
            key={startIndex}
            defaultValue={String(start.durations[0]?.minutes ?? "")}
          >
            {start.durations.map((d) => (
              <option key={d.minutes} value={d.minutes}>
                {d.label}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-attendees`}>Personas</Label>
          <Input
            id={`${id}-attendees`}
            name="attendees"
            type="number"
            inputMode="numeric"
            min={1}
            max={capacity}
            defaultValue={1}
          />
        </div>
      </div>
      {paid ? (
        <p
          className="text-sm text-muted-foreground"
          data-testid="cancel-policy"
        >
          Puedes cancelar con devolución de todo hasta el {start.cancelUntil};
          si cancelas después del {start.cancelUntil}, no hay devolución.
        </p>
      ) : null}
      <Button
        type="submit"
        disabled={pending || checkout !== null}
        className="self-start"
      >
        <CalendarCheck />{" "}
        {pending ? "Reservando…" : paid ? "Reservar y pagar" : "Reservar"}
      </Button>
      <WompiRedirect checkout={checkout} />
      {result ? (
        <p
          role={result.ok ? "status" : "alert"}
          className={result.ok ? "text-sm" : "text-sm text-destructive"}
          data-testid="reservation-result"
        >
          {result.message}
        </p>
      ) : null}
    </form>
  );
}

export function CancelReservationButton({
  reservationId,
  confirmText = "¿Cancelar esta reserva?",
}: {
  reservationId: string;
  confirmText?: string;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="flex flex-col items-start gap-1">
      <Button
        variant="outline"
        size="sm"
        disabled={pending}
        onClick={() => {
          if (!window.confirm(confirmText)) return;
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

/** Abre Wompi para pagar una reserva apartada. El monto lo fija el servidor. */
export function PayReservationButton({
  reservationId,
}: {
  reservationId: string;
}) {
  const [pending, startTransition] = useTransition();
  const [checkout, setCheckout] = useState<Checkout | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = pending || checkout !== null;
  return (
    <span className="flex flex-col items-start gap-1">
      <Button
        size="sm"
        disabled={busy}
        onClick={() => {
          startTransition(async () => {
            setError(null);
            const result = await payReservationAction(reservationId);
            if (result.ok) setCheckout(result.data);
            else setError(result.error);
          });
        }}
      >
        <CreditCard /> {busy ? "Abriendo Wompi…" : "Pagar"}
      </Button>
      {error ? (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      ) : null}
      <WompiRedirect checkout={checkout} />
    </span>
  );
}
