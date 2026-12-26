"use client";

import { useState, useTransition } from "react";
import { Download } from "lucide-react";

import { Button } from "@/components/ui/button";

import { issueResidentCertificateAction } from "./actions";

/** Emite (o reutiliza) el paz y salvo del residente y abre la descarga del PDF. */
export function DownloadCertificateButton() {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            setError(null);
            const result = await issueResidentCertificateAction();
            if (result.ok) window.location.assign(result.data.downloadHref);
            else setError(result.error);
          })
        }
      >
        <Download /> {pending ? "Preparando…" : "Descargar paz y salvo"}
      </Button>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
