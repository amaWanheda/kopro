"use client";

import { useEffect, useState } from "react";

import { BrandLogo } from "@/components/brand/brand-logo";
import { cn } from "@/lib/utils";

/** A partir de este tiempo se avisa que la carga va lenta. */
export const SLOW_LOADING_MS = 5000;

export const LOADING_TEXT = "Cargando tu información…";
export const SLOW_LOADING_TEXT = "Está tardando un poco más de lo normal. No cierres esta página.";

/** Aviso de demora: aparece solo si la carga pasa de `SLOW_LOADING_MS`. */
function useSlow(): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setSlow(true), SLOW_LOADING_MS);
    return () => window.clearTimeout(id);
  }, []);
  return slow;
}

/** Anillo giratorio con los colores de la marca; quieto si el sistema pide menos movimiento. */
export function Spinner({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block size-4 shrink-0 rounded-full border-2 border-current border-r-transparent motion-safe:animate-spin",
        className,
      )}
    />
  );
}

/**
 * Pantalla de carga tras el ingreso, hasta que aparece el portal o el panel.
 * Marca, colores y logo vienen de la configuración de marca.
 */
export function LoadingScreen() {
  const slow = useSlow();
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-6 bg-background px-6 text-center"
    >
      <div className="relative grid size-28 place-items-center">
        <span
          aria-hidden
          className="absolute inset-0 rounded-full border-4 border-primary/15 border-t-primary motion-safe:animate-spin motion-safe:[animation-duration:1.4s]"
        />
        <span aria-hidden className="motion-safe:animate-pulse">
          <BrandLogo variant="compact" className="w-16" />
        </span>
      </div>
      <p className="text-lg font-semibold [color:var(--brand-accent)]">
        {LOADING_TEXT}
      </p>
      {slow ? <p className="max-w-sm text-sm text-muted-foreground">{SLOW_LOADING_TEXT}</p> : null}
    </div>
  );
}

/** Carga de una sección: el menú sigue visible y solo el contenido muestra que espera. */
export function SectionLoading() {
  const slow = useSlow();
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-center"
    >
      <Spinner className="size-8 border-[3px] text-primary" />
      <p className="text-sm font-medium text-muted-foreground">{LOADING_TEXT}</p>
      {slow ? <p className="max-w-sm text-sm text-muted-foreground">{SLOW_LOADING_TEXT}</p> : null}
    </div>
  );
}
