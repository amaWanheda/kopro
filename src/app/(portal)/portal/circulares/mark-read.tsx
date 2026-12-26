"use client";

import { useEffect, useRef } from "react";

import { markCircularReadAction } from "./actions";

/**
 * Registra la lectura cuando el detalle se muestra en el navegador. Un efecto no
 * corre al precargar el enlace ni al generar la página en el servidor. Si se
 * repite (modo estricto de React), el servidor ignora la segunda.
 */
export function MarkCircularRead({ circularId }: { circularId: string }) {
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    void markCircularReadAction(circularId);
  }, [circularId]);
  return null;
}
