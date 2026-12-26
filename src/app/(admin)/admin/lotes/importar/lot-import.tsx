"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { CircleCheck, TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { IMPORT_MAX_BYTES, LOT_LOCATION_LABELS, LOT_STATUS_LABELS } from "@/config/lots";
import { formatArea } from "@/lib/area";

import { confirmLotImportAction, previewLotImportAction, type ImportPreview } from "../actions";

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString("es-CO")} ${n === 1 ? one : many}`;

export function LotImport({ projectId }: { projectId: string }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [imported, setImported] = useState<{ imported: number; soldAsAvailable: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const input = useRef<HTMLInputElement>(null);

  function choose(next: File | null) {
    setFile(next);
    setPreview(null);
    setImported(null);
    setError(null);
  }

  /** Sin `confirm`, solo revisa; con la vista previa aceptada, importa. */
  function send(chosen: File, confirm: ImportPreview | null) {
    if (chosen.size > IMPORT_MAX_BYTES) {
      setError("El archivo supera 900 KB. Quita hojas o imágenes, o divídelo.");
      return;
    }
    setError(null);
    startTransition(async () => {
      const form = new FormData();
      form.set("file", chosen);
      try {
        if (!confirm) {
          const result = await previewLotImportAction(projectId, form);
          if (result.ok) setPreview(result.data);
          else setError(result.error);
          return;
        }
        form.set("expectedValid", String(confirm.validCount));
        const result = await confirmLotImportAction(projectId, form);
        setPreview(null);
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setImported(result.data);
        setFile(null);
        if (input.current) input.current.value = "";
      } catch {
        // El navegador no puede releer un archivo que cambió en el disco, o se cayó la red.
        setPreview(null);
        setError("No pudimos enviar el archivo. Elígelo de nuevo.");
      }
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="rounded-2xl border bg-card p-5">
        <Label htmlFor="lot-file">Archivo de Excel (.xlsx) o CSV</Label>
        <p id="lot-file-hint" className="mt-1 text-sm text-muted-foreground">
          La primera fila lleva los títulos: manzana, lote, área m², ubicación (esquinero o
          medianero) y estado (con propietario o sin propietario). Las demás columnas se ignoran. Un lote con
          propietario siempre tiene residente: esos lotes entran sin propietario hasta que se les asigna uno.
        </p>
        <div className="mt-3 flex flex-col gap-3 sm:flex-row">
          <Input
            ref={input}
            id="lot-file"
            type="file"
            accept=".xlsx,.csv"
            aria-describedby="lot-file-hint"
            className="py-2"
            disabled={pending}
            onChange={(e) => choose(e.target.files?.[0] ?? null)}
          />
          <Button
            disabled={!file || pending || preview !== null}
            onClick={() => (file ? send(file, null) : undefined)}
          >
            {pending && !preview ? "Revisando…" : "Revisar archivo"}
          </Button>
        </div>
        {error ? (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>

      {imported !== null ? (
        <div
          role="status"
          className="flex flex-col items-start gap-3 rounded-2xl bg-mint p-5 text-mint-ink sm:flex-row sm:items-center sm:justify-between"
        >
          <div>
            <p className="flex items-center gap-2 font-semibold">
              <CircleCheck className="size-5 shrink-0" />
              {plural(imported.imported, "lote importado", "lotes importados")}
            </p>
            {imported.soldAsAvailable > 0 ? <SoldAsAvailable count={imported.soldAsAvailable} /> : null}
          </div>
          <Button asChild variant="outline">
            <Link href="/admin/lotes">Ver lotes</Link>
          </Button>
        </div>
      ) : null}

      {preview && file ? (
        <>
          <div className="flex flex-col gap-4 rounded-2xl border bg-card p-5 sm:flex-row sm:items-center sm:justify-between">
            <div role="status">
              <p className="font-semibold">
                {plural(preview.validCount, "fila válida", "filas válidas")} de{" "}
                {preview.total.toLocaleString("es-CO")}
              </p>
              {preview.soldAsAvailable > 0 ? <SoldAsAvailable count={preview.soldAsAvailable} /> : null}
              {preview.errorCount > 0 ? (
                <p className="text-sm text-muted-foreground">
                  {plural(
                    preview.errorCount,
                    "fila con error no se importará.",
                    "filas con error no se importarán.",
                  )}{" "}
                  Puedes corregir el archivo y revisarlo de nuevo.
                </p>
              ) : null}
            </div>
            <Button disabled={pending || preview.validCount === 0} onClick={() => send(file, preview)}>
              {pending ? "Importando…" : `Importar ${plural(preview.validCount, "lote", "lotes")}`}
            </Button>
          </div>

          {preview.errorCount > 0 ? (
            <section aria-label="Errores del archivo" className="rounded-2xl border bg-card p-5">
              <h2 className="flex items-center gap-2 text-lg">
                <TriangleAlert className="size-5 text-destructive" /> Errores
              </h2>
              <ul className="mt-3 max-h-80 divide-y overflow-y-auto text-sm">
                {preview.errors.map((e) => (
                  <li key={e.row} className="flex gap-3 py-2">
                    <span className="w-16 shrink-0 font-semibold">Fila {e.row}</span>
                    <span>{e.message}</span>
                  </li>
                ))}
              </ul>
              {preview.errorCount > preview.errors.length ? (
                <p className="mt-2 text-sm text-muted-foreground">
                  Se muestran los primeros {preview.errors.length}.
                </p>
              ) : null}
            </section>
          ) : null}

          {preview.validCount > 0 ? (
            <section aria-label="Vista previa" className="rounded-2xl border bg-card">
              <h2 className="p-5 pb-2 text-lg">Vista previa</h2>
              <Table>
                <TableHeader>
                  <TableRow>
                    {["Manzana", "Lote", "Área", "Ubicación", "Estado"].map((h) => (
                      <TableHead key={h} className="first:pl-5 last:pr-5">
                        {h}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preview.valid.map((l) => (
                    <TableRow key={`${l.blockNumber}-${l.lotNumber}`}>
                      <TableCell className="pl-5">{l.blockNumber}</TableCell>
                      <TableCell>{l.lotNumber}</TableCell>
                      <TableCell>{formatArea(l.areaM2)}</TableCell>
                      <TableCell>{LOT_LOCATION_LABELS[l.location]}</TableCell>
                      <TableCell className="pr-5">{LOT_STATUS_LABELS[l.status]}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {preview.validCount > preview.valid.length ? (
                <p className="border-t px-5 py-3 text-sm text-muted-foreground">
                  Se muestran las primeras {preview.valid.length} de{" "}
                  {preview.validCount.toLocaleString("es-CO")}.
                </p>
              ) : null}
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/** Las filas "vendido" no traen residente: entran disponibles y pasan a vendido al asignarlo. */
function SoldAsAvailable({ count }: { count: number }) {
  return (
    <p className="text-sm">
      {count === 1
        ? "1 lote marcado con propietario entra sin propietario porque no tiene residente."
        : `${count.toLocaleString("es-CO")} lotes marcados con propietario entran sin propietario porque no tienen residente.`}{" "}
      Quedan con propietario al importar o asignar su residente.
    </p>
  );
}
