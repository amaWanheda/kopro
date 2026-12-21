"use client";

import { useState, useTransition, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { newPasswordSchema, PASSWORD_RULE_HINT } from "@/lib/validation/password";

import { setNewPasswordAction } from "./actions";

/** `email`: el del usuario, para avisar antes de enviar si la usa como contraseña. */
export function NewPasswordForm({ email }: { email: string }) {
  const [error, setError] = useState<{ error: string; field?: string } | null>(null);
  const [pending, startTransition] = useTransition();

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.currentTarget));
    const parsed = newPasswordSchema(email).safeParse(data);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setError({ error: issue?.message ?? "Revisa la contraseña.", field: String(issue?.path[0] ?? "") });
      return;
    }
    setError(null);
    // El servidor vuelve a validar; si todo sale bien, redirige al panel.
    startTransition(async () => setError(await setNewPasswordAction(data)));
  }

  const invalid = (field: string) => (error?.field === field ? true : undefined);
  return (
    <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4" noValidate>
      <div className="flex flex-col gap-2">
        <Label htmlFor="password">Nueva contraseña</Label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="new-password"
          aria-invalid={invalid("password")}
          aria-describedby="password-hint"
        />
        <p id="password-hint" className="text-xs text-muted-foreground">
          {PASSWORD_RULE_HINT}
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="confirm">Repite la contraseña</Label>
        <Input
          id="confirm"
          name="confirm"
          type="password"
          autoComplete="new-password"
          aria-invalid={invalid("confirm")}
        />
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error.error}</p> : null}
      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Guardando…" : "Guardar contraseña"}
      </Button>
    </form>
  );
}
