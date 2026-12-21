"use client";

import { useState, useTransition, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { residentLoginSchema } from "@/lib/validation/login";

import { residentLoginAction } from "./actions";
import { ProjectCombobox } from "./project-combobox";

/**
 * Ingreso del residente: proyecto, manzana, lote y cédula. Zod valida aquí para
 * dar respuesta rápida y se repite en el servidor, que es donde vale.
 */
export function LoginForm({
  projects,
  initialProjectId,
  loadError,
}: {
  projects: readonly { id: string; name: string }[];
  initialProjectId: string | null;
  loadError: string | null;
}) {
  const [projectId, setProjectId] = useState(initialProjectId);
  const [error, setError] = useState<string | null>(loadError);
  const [pending, startTransition] = useTransition();
  const invalid = error ? true : undefined;

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = { ...Object.fromEntries(new FormData(e.currentTarget)), projectId };
    const parsed = residentLoginSchema.safeParse(data);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Revisa los datos.");
      return;
    }
    setError(null);
    startTransition(async () => {
      // Si los datos coinciden, la acción redirige al portal.
      const result = await residentLoginAction(data);
      setError(result.error);
    });
  }

  return (
    <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4" noValidate>
      <div className="flex flex-col gap-2">
        <Label htmlFor="project">Proyecto</Label>
        <ProjectCombobox
          id="project"
          options={projects}
          value={projectId}
          onChange={setProjectId}
          invalid={error !== null}
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-2">
          <Label htmlFor="blockNumber">Manzana</Label>
          <Input
            id="blockNumber"
            name="blockNumber"
            autoComplete="off"
            placeholder="4"
            maxLength={5}
            aria-invalid={invalid}
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="lotNumber">Lote</Label>
          <Input
            id="lotNumber"
            name="lotNumber"
            autoComplete="off"
            placeholder="12"
            maxLength={5}
            aria-invalid={invalid}
          />
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="cedula">Número de cédula</Label>
        <Input
          id="cedula"
          name="cedula"
          inputMode="numeric"
          autoComplete="off"
          placeholder="Sin puntos ni espacios"
          aria-invalid={invalid}
        />
      </div>

      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}

      <Button type="submit" size="lg" disabled={pending}>
        {pending ? "Ingresando…" : "Ingresar"}
      </Button>
      <p className="text-center text-xs text-muted-foreground">
        Al continuar aceptas el tratamiento de tus datos personales según la Ley 1581 de 2012.
      </p>
    </form>
  );
}
