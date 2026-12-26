"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";

import { Spinner } from "@/components/feedback/loading-screen";
import { Button } from "@/components/ui/button";
import { dataPolicy, DATA_POLICY_PATH } from "@/config/data-policy";

import { acceptDataConsentAction } from "./actions";

/**
 * Casilla de autorización y botón «Continuar». `version` es la versión que se
 * le mostró: si cambió mientras la leía, el servidor no guarda nada.
 */
export function ConsentForm({ version }: { version: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const { before, linkText, after } = dataPolicy.authorization;

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const accepted = new FormData(event.currentTarget).get("accepted") === "on";
    startTransition(async () => {
      // Si todo va bien, la acción redirige al portal.
      const result = await acceptDataConsentAction({ accepted, version });
      setError(result.error);
      if (result.stale) router.refresh();
    });
  }

  return (
    <form onSubmit={onSubmit} noValidate className="mt-5 flex flex-col gap-4">
      <label className="flex cursor-pointer items-start gap-3 rounded-xl border p-4 text-sm leading-relaxed">
        <input
          type="checkbox"
          name="accepted"
          disabled={pending}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "consent-error" : undefined}
          onChange={() => setError(null)}
          className="mt-1 size-5 shrink-0 accent-primary"
        />
        <span>
          {before}{" "}
          <a
            href={DATA_POLICY_PATH}
            target="_blank"
            rel="noopener"
            className="font-semibold text-primary underline underline-offset-4"
          >
            {linkText}
          </a>
          {after}
        </span>
      </label>
      {error ? (
        <p id="consent-error" role="alert" className="text-sm font-medium text-destructive">
          {error}
        </p>
      ) : null}
      <Button type="submit" size="lg" disabled={pending} aria-busy={pending || undefined}>
        {pending ? (
          <>
            <Spinner />
            Guardando…
          </>
        ) : (
          "Continuar"
        )}
      </Button>
    </form>
  );
}
