"use client";

import { useState, useTransition, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { changePasswordSchema, PASSWORD_RULE_HINT } from "@/lib/validation/password";

import { changeOwnPasswordAction } from "./actions";

type Status = { kind: "error"; message: string; field?: string } | { kind: "ok" } | null;

const FIELDS = [
  { name: "current", label: "Contraseña actual", autoComplete: "current-password" },
  { name: "password", label: "Nueva contraseña", autoComplete: "new-password", hint: PASSWORD_RULE_HINT },
  { name: "confirm", label: "Repite la nueva contraseña", autoComplete: "new-password" },
] as const;

export function ChangePasswordForm({ email }: { email: string }) {
  const [status, setStatus] = useState<Status>(null);
  const [pending, startTransition] = useTransition();

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    const parsed = changePasswordSchema(email).safeParse(data);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      setStatus({ kind: "error", message: issue?.message ?? "Revisa los datos.", field: String(issue?.path[0] ?? "") });
      return;
    }
    setStatus(null);
    // El servidor vuelve a validar todo y comprueba la contraseña actual.
    startTransition(async () => {
      const result = await changeOwnPasswordAction(data);
      if (result.ok) {
        form.reset();
        setStatus({ kind: "ok" });
      } else {
        const field = result.fields ? Object.keys(result.fields)[0] : undefined;
        setStatus({ kind: "error", message: result.error, field });
      }
    });
  }

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
      {FIELDS.map((f) => (
        <div key={f.name} className="flex flex-col gap-2">
          <Label htmlFor={f.name}>{f.label}</Label>
          <Input
            id={f.name}
            name={f.name}
            type="password"
            autoComplete={f.autoComplete}
            aria-invalid={status?.kind === "error" && status.field === f.name ? true : undefined}
            aria-describedby={"hint" in f ? `${f.name}-hint` : undefined}
          />
          {"hint" in f ? (
            <p id={`${f.name}-hint`} className="text-xs text-muted-foreground">
              {f.hint}
            </p>
          ) : null}
        </div>
      ))}
      {status?.kind === "error" ? (
        <p role="alert" className="text-sm text-destructive">{status.message}</p>
      ) : null}
      {status?.kind === "ok" ? (
        <p role="status" className="text-sm text-primary">
          Contraseña actualizada. Cerramos tus sesiones en otros dispositivos.
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="self-start">
        {pending ? "Guardando…" : "Cambiar contraseña"}
      </Button>
    </form>
  );
}
