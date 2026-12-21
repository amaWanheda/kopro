"use client";

import { Download } from "lucide-react";

import { Button } from "@/components/ui/button";

/** Abre la impresión del navegador, donde se elige «Guardar como PDF». */
export function PrintButton() {
  return (
    <Button type="button" onClick={() => window.print()}>
      <Download /> Descargar PDF
    </Button>
  );
}
