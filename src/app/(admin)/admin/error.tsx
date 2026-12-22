"use client";

import * as Sentry from "@sentry/nextjs";
import Link from "next/link";
import { useEffect } from "react";

import { Button } from "@/components/ui/button";
import { isForbiddenError } from "@/lib/forbidden";

/**
 * Error en una página del panel. Mensaje genérico: nunca muestra el error
 * interno. La falta de permiso es esperada y no se reporta a Sentry.
 */
export default function AdminError({ error, retry }: { error: unknown; retry: () => void }) {
  const forbidden = isForbiddenError(error);

  useEffect(() => {
    if (!forbidden) Sentry.captureException(error);
  }, [error, forbidden]);

  return (
    <section role="alert" className="mx-auto flex max-w-md flex-col items-center gap-4 py-16 text-center">
      <h1 className="text-2xl font-extrabold">
        {forbidden ? "No tienes permiso para ver esta página" : "Algo salió mal"}
      </h1>
      <p className="text-muted-foreground">
        {forbidden
          ? "Si crees que deberías tener acceso, pídeselo a la administración."
          : "No pudimos cargar esta página. Intenta de nuevo en unos minutos."}
      </p>
      <div className="flex gap-2">
        {forbidden ? null : (
          <Button variant="outline" onClick={() => retry()}>
            Intentar de nuevo
          </Button>
        )}
        <Button asChild>
          <Link href="/admin">Volver al inicio</Link>
        </Button>
      </div>
    </section>
  );
}
