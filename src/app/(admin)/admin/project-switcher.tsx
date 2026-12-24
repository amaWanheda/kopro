"use client";

import { unstable_rethrow } from "next/navigation";
import { useOptimistic, useState, useTransition } from "react";

import { NativeSelect } from "@/components/ui/native-select";

import { setActiveProjectAction } from "./actions";

const SWITCH_FAILED = "No se pudo cambiar de proyecto. Intenta de nuevo.";

/**
 * Selector del proyecto activo: el superadmin y quien tiene varios proyectos.
 * Muestra siempre `activeId`, el proyecto de la sesión que llega del servidor;
 * mientras cambia, el elegido (optimista), y si falla vuelve solo al anterior.
 */
export function ProjectSwitcher({
  projects,
  activeId,
}: {
  projects: { id: string; name: string; active: boolean }[];
  activeId: string | null;
}) {
  const [pending, startTransition] = useTransition();
  const [shownId, setShownId] = useOptimistic(activeId ?? "");
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="min-w-0 flex-1 sm:flex-none" aria-busy={pending}>
      <NativeSelect
        aria-label="Proyecto activo"
        aria-describedby={pending ? "project-switcher-status" : undefined}
        className="sm:max-w-64"
        value={shownId}
        disabled={pending}
        onChange={(e) => {
          const { value } = e.target;
          setError(null);
          startTransition(async () => {
            setShownId(value);
            try {
              const result = await setActiveProjectAction(value);
              if (!result.ok) setError(result.error);
            } catch (err) {
              // El `redirect` de la acción llega como excepción: es Next quien navega.
              unstable_rethrow(err);
              // Red caída u error del servidor: `shownId` vuelve a `activeId`.
              setError(SWITCH_FAILED);
            }
          });
        }}
      >
        <option value="" disabled>
          Elige un proyecto
        </option>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.active ? p.name : `${p.name} (inactivo)`}
          </option>
        ))}
      </NativeSelect>
      {pending ? (
        <p id="project-switcher-status" role="status" className="text-xs text-muted-foreground">
          Cambiando de proyecto…
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
