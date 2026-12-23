"use client";

import { useState, useTransition } from "react";

import { NativeSelect } from "@/components/ui/native-select";

import { setActiveProjectAction } from "./actions";

/** Selector del proyecto activo: el superadmin y quien tiene varios proyectos. */
export function ProjectSwitcher({
  projects,
  activeId,
}: {
  projects: { id: string; name: string; active: boolean }[];
  activeId: string | null;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="min-w-0 flex-1 sm:flex-none">
      <NativeSelect
        aria-label="Proyecto activo"
        className="sm:max-w-64"
        value={activeId ?? ""}
        disabled={pending}
        onChange={(e) => {
          const { value } = e.target;
          setError(null);
          startTransition(async () => {
            const result = await setActiveProjectAction(value);
            if (!result.ok) setError(result.error);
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
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
