"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";

import { SubmitButton } from "@/components/feedback/submit-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { staffLoginSchema } from "@/lib/validation/login";

import { staffLoginAction } from "./actions";

export function StaffLoginForm() {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const passwordRef = useRef<HTMLInputElement>(null);
  const invalid = error ? true : undefined;

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.currentTarget));
    const parsed = staffLoginSchema.safeParse(data);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Revisa los datos.");
      return;
    }
    setError(null);
    startTransition(async () => {
      // Si las credenciales son válidas, la acción redirige al panel.
      const result = await staffLoginAction(data);
      // Si falla, se conserva lo escrito salvo la contraseña.
      if (passwordRef.current) passwordRef.current.value = "";
      setError(result.error);
    });
  }

  return (
    <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4" noValidate>
      <div className="flex flex-col gap-2">
        <Label htmlFor="email">Correo</Label>
        <Input id="email" name="email" type="email" autoComplete="username" aria-invalid={invalid} />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="password">Contraseña</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          ref={passwordRef}
          aria-invalid={invalid}
        />
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <SubmitButton pending={pending} />
    </form>
  );
}
