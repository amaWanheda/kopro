"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { CircleCheck, Download, TriangleAlert } from "lucide-react";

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
import { IMPORT_MAX_BYTES } from "@/config/lots";
import { formatPeriodDay } from "@/lib/dates";
import { formatCOP } from "@/lib/money";

import {
  confirmResidentImportAction,
  previewResidentImportAction,
  type ResidentImportPreview,
} from "../actions";

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString("es-CO")} ${n === 1 ? one : many}`;

export function ResidentImport({ projectId }: { projectId: string }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ResidentImportPreview | null>(null);
  const [imported, setImported] = useState<{ residents: number; lots: number } | null>(null);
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
  function send(chosen: File, confirm: ResidentImportPreview | null) {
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
          const result = await previewResidentImportAction(projectId, form);
          if (result.ok) setPreview(result.data);
          else setError(result.error);
          return;
        }
        form.set("residents", String(confirm.residentCount));
        form.set("lots", String(confirm.lotCount));
        const result = await confirmResidentImportAction(projectId, form);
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

  const blocked = preview !== null && preview.errorCount > 0;

  return (
    <div className="flex flex-col gap-6">
      <div className="rounded-2xl border bg-card p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <Label htmlFor="resident-file">Archivo de Excel (.xlsx) o CSV</Label>
            <p id="resident-file-hint" className="mt-1 text-sm text-muted-foreground">
              La primera fila lleva los títulos: nombre, cédula, teléfono, correo, manzana y lote.
              Si un residente tiene varios lotes, usa una fila por lote con la misma cédula. Solo se
              aceptan lotes disponibles y sin residente; al importar quedan como vendidos. Cada
              residente autoriza el tratamiento de sus datos en su primer ingreso al portal.
            </p>
          </div>
          <Button asChild variant="outline" className="shrink-0">
            {/* Descarga: con <a> para que Next no la precargue. */}
            <a href="/admin/residentes/plantilla" download>
              <Download /> Descargar plantilla
            </a>
          </Button>
        </div>
        <div className="mt-3 flex flex-col gap-3 sm:flex-row">
          <Input
            ref={input}
            id="resident-file"
            type="file"
            accept=".xlsx,.csv"
            aria-describedby="resident-file-hint"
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
          <p className="flex items-center gap-2 font-semibold">
            <CircleCheck className="size-5 shrink-0" />
            {plural(imported.residents, "residente importado", "residentes importados")} con{" "}
            {plural(imported.lots, "lote", "lotes")}
          </p>
          <Button asChild variant="outline">
            <Link href="/admin/residentes">Ver residentes</Link>
          </Button>
        </div>
      ) : null}

      {preview && file ? (
        <>
          <div className="flex flex-col gap-4 rounded-2xl border bg-card p-5 sm:flex-row sm:items-center sm:justify-between">
            <div role="status">
              <p className="font-semibold">
                {plural(preview.total, "fila", "filas")}:{" "}
                {plural(preview.residentCount, "residente", "residentes")} con{" "}
                {plural(preview.lotCount, "lote", "lotes")}
              </p>
              {blocked ? (
                <p className="text-sm text-muted-foreground">
                  {plural(preview.errorCount, "fila tiene errores.", "filas tienen errores.")} No se
                  importará nada hasta que corrijas el archivo y lo revises de nuevo.
                </p>
              ) : null}
            </div>
            <Button disabled={pending || blocked} onClick={() => send(file, preview)}>
              {pending
                ? "Importando…"
                : `Importar ${plural(preview.residentCount, "residente", "residentes")}`}
            </Button>
          </div>

          {preview.currentFee && preview.currentFeeDefaulted > 0 ? (
            <p
              role="status"
              data-testid="current-fee-defaulted"
              className="flex gap-2 rounded-2xl bg-butter p-4 text-sm text-butter-ink"
            >
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>
                {formatPeriodDay(preview.currentFee.period)} ya tiene la cuota generada para los demás lotes (
                {formatCOP(preview.currentFee.amount)}).{" "}
                {plural(preview.currentFeeDefaulted, "lote no indica", "lotes no indican")} «cuota_mes_actual»: se
                importarán sin cuota de este mes («ninguna»). Para cobrarla, escribe en esa columna completa,
                proporcional o un monto, y revisa el archivo de nuevo.
              </span>
            </p>
          ) : null}

          {blocked ? (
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

          {preview.residentCount > 0 ? (
            <section aria-label="Vista previa" className="rounded-2xl border bg-card">
              <h2 className="p-5 pb-2 text-lg">Vista previa</h2>
              <Table>
                <TableHeader>
                  <TableRow>
                    {["Nombre", "Cédula", "Contacto", "Lotes"].map((h) => (
                      <TableHead key={h} className="first:pl-5 last:pr-5">
                        {h}
                      </TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preview.residents.map((r) => (
                    <TableRow key={`${r.documentLast4}-${r.lots.join()}`}>
                      <TableCell className="pl-5 font-semibold">{r.fullName}</TableCell>
                      <TableCell>
                        <span aria-hidden="true">•••• </span>
                        <span className="sr-only">terminada en </span>
                        {r.documentLast4}
                      </TableCell>
                      <TableCell>
                        {r.phone || r.email ? (
                          <div className="min-w-0 break-words">
                            {r.phone ? <p>{r.phone}</p> : null}
                            {r.email ? <p className="text-xs text-muted-foreground">{r.email}</p> : null}
                          </div>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="pr-5">
                        <ul>
                          {r.lots.map((l) => (
                            <li key={l}>{l}</li>
                          ))}
                        </ul>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {preview.residentCount > preview.residents.length ? (
                <p className="border-t px-5 py-3 text-sm text-muted-foreground">
                  Se muestran los primeros {preview.residents.length} de{" "}
                  {preview.residentCount.toLocaleString("es-CO")}.
                </p>
              ) : null}
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
