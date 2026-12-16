"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, IdCard, MessageCircle, Building2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { identifySchema, otpSchema } from "@/lib/validation/login";

type Method = "cedula" | "apartamento";

/**
 * Flujo de ingreso por OTP (solo interfaz).
 * PENDIENTE: conectar el envío y la verificación del código cuando se
 * definan la autenticación y el proveedor de WhatsApp/SMS. La validación
 * debe repetirse en el servidor con los mismos esquemas de Zod.
 */
export function LoginForm() {
  const router = useRouter();
  const [method, setMethod] = useState<Method>("cedula");
  const [step, setStep] = useState<"identify" | "otp">("identify");
  const [error, setError] = useState<string | null>(null);

  function handleIdentify(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.currentTarget));
    const parsed = identifySchema.safeParse({ ...data, method });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Revisa los datos.");
      return;
    }
    setError(null);
    setStep("otp");
  }

  function handleOtp(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const parsed = otpSchema.safeParse(Object.fromEntries(new FormData(e.currentTarget)));
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Código inválido.");
      return;
    }
    setError(null);
    router.push("/portal");
  }

  if (step === "otp") {
    return (
      <form onSubmit={handleOtp} className="mt-6 flex flex-col gap-4" noValidate>
        <div className="flex items-center gap-3 rounded-2xl bg-mint/70 p-4 text-sm text-mint-ink">
          <MessageCircle className="size-5 shrink-0" />
          Enviamos un código de 6 dígitos a tu WhatsApp registrado.
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="code">Código de verificación</Label>
          <Input
            id="code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="••••••"
            className="h-14 text-center font-mono text-2xl tracking-[0.5em]"
            aria-invalid={error ? true : undefined}
            autoFocus
          />
        </div>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <Button type="submit" size="lg">Ingresar</Button>
        <div className="flex items-center justify-between text-sm">
          <button
            type="button"
            onClick={() => {
              setStep("identify");
              setError(null);
            }}
            className="inline-flex cursor-pointer items-center gap-1 text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-4" /> Cambiar datos
          </button>
          <button type="button" className="cursor-pointer font-semibold text-primary hover:underline">
            Enviar por SMS
          </button>
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={handleIdentify} className="mt-6 flex flex-col gap-4" noValidate>
      <div role="tablist" aria-label="Forma de ingreso" className="grid grid-cols-2 gap-1 rounded-full bg-muted p-1">
        {(
          [
            { value: "cedula", label: "Cédula", icon: IdCard },
            { value: "apartamento", label: "Apartamento", icon: Building2 },
          ] as const
        ).map((m) => (
          <button
            key={m.value}
            type="button"
            role="tab"
            aria-selected={method === m.value}
            onClick={() => {
              setMethod(m.value);
              setError(null);
            }}
            className={cn(
              "flex cursor-pointer items-center justify-center gap-2 rounded-full py-2 text-sm font-semibold text-muted-foreground transition-all",
              method === m.value && "bg-card text-foreground shadow-sm",
            )}
          >
            <m.icon className="size-4" />
            {m.label}
          </button>
        ))}
      </div>

      {method === "cedula" ? (
        <div className="flex flex-col gap-2">
          <Label htmlFor="cedula">Número de cédula</Label>
          <Input
            id="cedula"
            name="cedula"
            inputMode="numeric"
            autoComplete="off"
            placeholder="Sin puntos ni espacios"
            aria-invalid={error ? true : undefined}
          />
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-2">
            <Label htmlFor="tower">Torre</Label>
            <Input id="tower" name="tower" inputMode="numeric" placeholder="4" aria-invalid={error ? true : undefined} />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="unit">Apartamento</Label>
            <Input id="unit" name="unit" inputMode="numeric" placeholder="802" aria-invalid={error ? true : undefined} />
          </div>
        </div>
      )}

      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}

      <Button type="submit" size="lg">
        <MessageCircle /> Enviar código por WhatsApp
      </Button>
      <p className="text-center text-xs text-muted-foreground">
        Al continuar aceptas el tratamiento de tus datos personales según la Ley 1581 de 2012.
      </p>
    </form>
  );
}
