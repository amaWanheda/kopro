"use client";

import { useState, useTransition } from "react";
import { Building2 } from "lucide-react";

import { Button } from "@/components/ui/button";

import { setActiveProjectAction } from "./actions";

/** Para quien tiene varios proyectos y aún no eligió (o el último ya no le sirve). */
export function ProjectChoices({
  projects,
}: {
  projects: { id: string; name: string }[];
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="space-y-3">
      <ul className="divide-y rounded-2xl border bg-card">
        {projects.map((p) => (
          <li key={p.id} className="flex items-center gap-3 px-4 py-3 md:px-5">
            <Building2 className="size-5 shrink-0 text-primary" />
            <span className="min-w-0 flex-1 truncate font-semibold">{p.name}</span>
            <Button
              disabled={pending}
              onClick={() => {
                setError(null);
                startTransition(async () => {
                  const result = await setActiveProjectAction(p.id);
                  if (!result.ok) setError(result.error);
                });
              }}
            >
              Entrar a {p.name}
            </Button>
          </li>
        ))}
      </ul>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
