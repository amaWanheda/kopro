"use client";

import { useEffect, useState, useTransition, type FormEvent } from "react";
import { ArrowLeft, MessageCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OTP_CONFIG } from "@/config/auth";
import { identifySchema, otpSchema } from "@/lib/validation/login";

import { requestCodeAction, resendCodeAction, verifyCodeAction } from "./actions";

/**
 * Ingreso del residente: cédula y apartamento juntos, luego el código por
 * WhatsApp (SMS como respaldo). Zod valida aquí para dar respuesta rápida y
 * se repite en el servidor, que es donde vale.
 */
export function LoginForm() {
  const [step, setStep] = useState<"identify" | "otp">("identify");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  function handleIdentify(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.currentTarget));
    const parsed = identifySchema.safeParse(data);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Revisa los datos.");
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await requestCodeAction(data);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setNotice(null);
      setCooldown(OTP_CONFIG.resendCooldownSeconds);
      setStep("otp");
    });
  }

  function handleOtp(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.currentTarget));
    const parsed = otpSchema.safeParse(data);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Código inválido.");
      return;
    }
    setError(null);
    startTransition(async () => {
      // Si el código es correcto, la acción redirige al portal.
      const result = await verifyCodeAction(data);
      if (!result.ok) setError(result.error);
    });
  }

  function handleResend(channel: "whatsapp" | "sms") {
    setError(null);
    startTransition(async () => {
      const result = await resendCodeAction({ channel });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setCooldown(OTP_CONFIG.resendCooldownSeconds);
      setNotice(
        channel === "sms"
          ? "Si tus datos coinciden, te enviamos un código nuevo por SMS."
          : "Si tus datos coinciden, te enviamos un código nuevo por WhatsApp.",
      );
    });
  }

  if (step === "otp") {
    return (
      <form onSubmit={handleOtp} className="mt-6 flex flex-col gap-4" noValidate>
        <div className="flex items-center gap-3 rounded-2xl bg-mint/70 p-4 text-sm text-mint-ink">
          <MessageCircle className="size-5 shrink-0" />
          {notice ??
            "Si tus datos coinciden, te enviamos un código de 6 dígitos a tu WhatsApp registrado."}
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
        <Button type="submit" size="lg" disabled={pending}>
          {pending ? "Verificando…" : "Ingresar"}
        </Button>
        <div className="flex items-center justify-between gap-2 text-sm">
          <button
            type="button"
            onClick={() => {
              setStep("identify");
              setError(null);
              setNotice(null);
            }}
            className="inline-flex cursor-pointer items-center gap-1 text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="size-4" /> Cambiar datos
          </button>
          {cooldown > 0 ? (
            <span className="text-muted-foreground" aria-live="polite">
              Reenviar en {cooldown} s
            </span>
          ) : (
            <span className="flex gap-3">
              <button
                type="button"
                disabled={pending}
                onClick={() => handleResend("whatsapp")}
                className="cursor-pointer font-semibold text-primary hover:underline disabled:opacity-50"
              >
                Reenviar
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => handleResend("sms")}
                className="cursor-pointer font-semibold text-primary hover:underline disabled:opacity-50"
              >
                Enviar por SMS
              </button>
            </span>
          )}
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={handleIdentify} className="mt-6 flex flex-col gap-4" noValidate>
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

      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-2">
          <Label htmlFor="tower">Torre</Label>
          <Input
            id="tower"
            name="tower"
            autoComplete="off"
            placeholder="4"
            maxLength={3}
            aria-invalid={error ? true : undefined}
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="unit">Apartamento</Label>
          <Input
            id="unit"
            name="unit"
            inputMode="numeric"
            autoComplete="off"
            placeholder="802"
            maxLength={5}
            aria-invalid={error ? true : undefined}
          />
        </div>
      </div>
      <p className="-mt-2 text-xs text-muted-foreground">
        Si tu conjunto no tiene torres, deja ese campo vacío.
      </p>

      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}

      <Button type="submit" size="lg" disabled={pending}>
        <MessageCircle /> {pending ? "Enviando…" : "Enviar código por WhatsApp"}
      </Button>
      <p className="text-center text-xs text-muted-foreground">
        Al continuar aceptas el tratamiento de tus datos personales según la Ley 1581 de 2012.
      </p>
    </form>
  );
}
