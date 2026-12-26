"use client";

import { useState, useTransition } from "react";
import { Download, FileCheck2, PenLine } from "lucide-react";

import { FormDialog, TextField } from "@/components/admin/form-dialog";
import { Button } from "@/components/ui/button";
import { formatDay } from "@/lib/dates";
import { SIGNATURE_HINT } from "@/lib/validation/peace-certificates";

import { issueCertificateAction, saveSignerAction } from "./actions";

/** Firmante nuevo: nombre, cargo e imagen. Cada cambio crea un registro; los certificados ya emitidos conservan el anterior. */
export function SignerForm({ projectId, hasSigner }: { projectId: string; hasSigner: boolean }) {
  return (
    <FormDialog
      trigger={
        <Button variant={hasSigner ? "outline" : "default"}>
          <PenLine /> {hasSigner ? "Cambiar firmante" : "Configurar firmante"}
        </Button>
      }
      title="Firmante del paz y salvo"
      description="Nombre, cargo e imagen de la firma que llevan los certificados nuevos. Los ya emitidos conservan la firma con que salieron."
      action={(data) => saveSignerAction(projectId, data)}
    >
      <TextField label="Nombre" name="name" maxLength={120} autoComplete="off" />
      <TextField label="Cargo" name="title" maxLength={120} autoComplete="off" />
      <TextField label="Imagen de la firma" name="signature" type="file" accept="image/png" hint={SIGNATURE_HINT} />
    </FormDialog>
  );
}

/** Emite el paz y salvo del lote (o devuelve el vigente) y ofrece la descarga a quien puede exportar. */
export function IssueCertificateButton({ projectId, lotId, canDownload }: { projectId: string; lotId: string; canDownload: boolean }) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: true; id: string; number: number; validUntil: string; reused: boolean } | { ok: false; error: string } | null>(null);

  return (
    <div className="flex flex-col items-start gap-3">
      <Button
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const response = await issueCertificateAction(projectId, lotId);
            setResult(response.ok ? { ok: true, ...response.data } : { ok: false, error: response.error });
          })
        }
      >
        <FileCheck2 /> {pending ? "Emitiendo…" : "Emitir paz y salvo"}
      </Button>
      {result?.ok ? (
        <div role="status" className="flex flex-col items-start gap-2 text-sm" data-testid="peace-issued">
          <p>
            {result.reused ? "Ya había un paz y salvo vigente" : "Paz y salvo emitido"}: <strong>No. {result.number}</strong>, válido hasta el{" "}
            {formatDay(result.validUntil)}.
          </p>
          {canDownload ? (
            <Button asChild variant="outline" size="sm">
              <a href={`/admin/paz-y-salvo/certificados/${result.id}/descargar`}>
                <Download /> Descargar PDF
              </a>
            </Button>
          ) : null}
        </div>
      ) : null}
      {result && !result.ok ? (
        <p role="alert" className="text-sm text-destructive">
          {result.error}
        </p>
      ) : null}
    </div>
  );
}
