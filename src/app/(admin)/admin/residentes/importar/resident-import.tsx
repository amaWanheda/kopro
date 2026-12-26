"use client";

import Link from "next/link";
import { type RefObject, useRef, useState, useTransition } from "react";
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
import {
  currentFeeChoiceSchema,
  EXTRA_FEE_AMOUNT_FIELD,
  EXTRA_FEE_OPTION_FIELD,
  extraFeeChoicesSchema,
  type CurrentFeeChoice,
} from "@/lib/current-fee";
import { formatPeriodDay } from "@/lib/dates";
import { formatCOP } from "@/lib/money";

import {
  confirmResidentImportAction,
  previewResidentImportAction,
  type ResidentImportPreview,
} from "../actions";
import { FeeOptions } from "../current-fee-choice";

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString("es-CO")} ${n === 1 ? one : many}`;

const listText = (items: string[]) =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} y ${items.at(-1)}`;

/** Por qué una elección aún no sirve: falta, el monto no es válido o supera la cuota; null si está bien. */
function choiceProblem(
  parsed: { success: true; data: CurrentFeeChoice | undefined } | { success: false },
  full: number,
): string | null {
  if (!parsed.success) return "escribe un monto válido";
  if (!parsed.data) return "";
  if (parsed.data.option === "manual" && parsed.data.amount > full) return `el monto no puede superar ${formatCOP(full)}`;
  return null;
}

/**
 * Lo que falta elegir en «Cuotas del mes en curso», con las mismas validaciones
 * del formulario de Residentes (el tope de cada cuota también lo comprueba el servidor).
 */
function missingChoices(preview: ResidentImportPreview, values: Record<string, FormDataEntryValue>): string[] {
  const missing: string[] = [];
  const label = (text: string, problem: string) => (problem ? `${text} (${problem})` : text);
  if (preview.currentFee && preview.currentFeePending > 0) {
    const problem = choiceProblem(currentFeeChoiceSchema.safeParse(values), preview.currentFee.amount);
    if (problem !== null) missing.push(label(`la cuota ordinaria de ${formatCOP(preview.currentFee.amount)}`, problem));
  }
  for (const extra of preview.currentExtraFees) {
    if (extra.pendingLots === 0) continue;
    const option = `${EXTRA_FEE_OPTION_FIELD}${extra.id}`;
    const amount = `${EXTRA_FEE_AMOUNT_FIELD}${extra.id}`;
    const parsed = extraFeeChoicesSchema.safeParse({ [option]: values[option], [amount]: values[amount] });
    const problem = choiceProblem(
      parsed.success ? { success: true, data: parsed.data[extra.id] } : { success: false },
      extra.amount,
    );
    if (problem !== null) missing.push(label(`la extraordinaria de ${formatCOP(extra.amount)}`, problem));
  }
  return missing;
}

export function ResidentImport({ projectId }: { projectId: string }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ResidentImportPreview | null>(null);
  const [imported, setImported] = useState<{ residents: number; lots: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const input = useRef<HTMLInputElement>(null);
  const choicesForm = useRef<HTMLFormElement>(null);
  const [missing, setMissing] = useState<string[]>([]);

  function showPreview(next: ResidentImportPreview) {
    setPreview(next);
    setMissing(missingChoices(next, {}));
  }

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
          if (result.ok) showPreview(result.data);
          else setError(result.error);
          return;
        }
        form.set("residents", String(confirm.residentCount));
        form.set("lots", String(confirm.lotCount));
        form.set("feesToken", confirm.feesToken);
        // La elección de «Cuotas del mes en curso» para los lotes sin decidir.
        if (choicesForm.current) {
          for (const [key, value] of new FormData(choicesForm.current)) form.set(key, value);
        }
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
  const asksFees =
    preview !== null &&
    ((preview.currentFee !== null && preview.currentFeePending > 0) ||
      preview.currentExtraFees.some((e) => e.pendingLots > 0));

  return (
    <div className="flex flex-col gap-6">
      <div className="rounded-2xl border bg-card p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <Label htmlFor="resident-file">Archivo de Excel (.xlsx) o CSV</Label>
            <p id="resident-file-hint" className="mt-1 text-sm text-muted-foreground">
              La primera fila lleva los títulos: nombre, cédula, teléfono, correo, manzana y lote.
              Si un residente tiene varios lotes, usa una fila por lote con la misma cédula. Solo se
              aceptan lotes sin propietario y sin residente; al importar quedan con propietario. Cada
              residente autoriza el tratamiento de sus datos en su primer ingreso al portal. Las
              columnas cuota_mes_actual y cuota_extraordinaria_mes_actual dicen qué hacer con las
              cuotas del mes en curso: completa, proporcional, ninguna o un monto. Si dejas la celda
              vacía, elegirás qué aplicar antes de importar.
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
            <div className="flex flex-col gap-2 sm:items-end">
              <Button
                disabled={pending || blocked || (asksFees && missing.length > 0)}
                aria-describedby={asksFees && !blocked && missing.length > 0 ? "fee-choices-missing" : undefined}
                onClick={() => send(file, preview)}
              >
                {pending
                  ? "Importando…"
                  : `Importar ${plural(preview.residentCount, "residente", "residentes")}`}
              </Button>
              {asksFees && !blocked && missing.length > 0 ? (
                <p id="fee-choices-missing" data-testid="fee-choices-missing" className="text-sm text-muted-foreground sm:max-w-xs sm:text-right">
                  Para importar, elige qué hacer con {listText(missing)}.
                </p>
              ) : null}
            </div>
          </div>

          {asksFees && !blocked ? (
            <ImportFeeChoices
              key={preview.feesToken}
              preview={preview}
              formRef={choicesForm}
              onChange={(values) => setMissing(missingChoices(preview, values))}
            />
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

/**
 * Sección obligatoria «Cuotas del mes en curso»: una elección para la ordinaria
 * y una por cada extraordinaria, que se aplica a todos los lotes sin decidir de
 * esa cuota (celda vacía en el Excel). Ninguna opción viene marcada.
 */
function ImportFeeChoices({
  preview,
  formRef,
  onChange,
}: {
  preview: ResidentImportPreview;
  formRef: RefObject<HTMLFormElement | null>;
  onChange: (values: Record<string, FormDataEntryValue>) => void;
}) {
  const month = formatPeriodDay(preview.currentFee?.period ?? preview.currentExtraFees[0]?.period ?? "");
  const affects = (n: number) => `Se aplica a ${plural(n, "lote", "lotes")} con la celda vacía en el archivo.`;
  return (
    <section aria-labelledby="import-fee-choices-title" className="rounded-2xl border bg-card p-5" data-testid="import-fee-choices">
      <h2 id="import-fee-choices-title" className="flex items-center gap-2 text-lg">
        <TriangleAlert className="size-5 shrink-0 text-butter-ink" aria-hidden /> Cuotas del mes en curso
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {month} ya tiene cuotas para los demás lotes. Elige qué hacer con cada una en los lotes que no lo indican en
        el archivo; las filas que sí lo indican conservan su valor. Los meses siguientes ya creados se aplican completos.
      </p>
      <form
        ref={formRef}
        className="mt-4 flex flex-col gap-3"
        autoComplete="off"
        noValidate
        onSubmit={(e) => e.preventDefault()}
        onChange={(e) => onChange(Object.fromEntries(new FormData(e.currentTarget)))}
      >
        {preview.currentFee && preview.currentFeePending > 0 ? (
          <fieldset className="rounded-xl border border-butter-ink/30 bg-butter/40 p-4" data-testid="import-current-fee-choice">
            <legend className="px-1 text-sm font-semibold">
              Cuota ordinaria de {month} · {formatCOP(preview.currentFee.amount)}
            </legend>
            <p className="mb-3 text-sm">{affects(preview.currentFeePending)}</p>
            <FeeOptions
              label="Cuota ordinaria del mes en curso"
              optionName="currentFeeOption"
              amountName="currentFeeAmount"
              amount={preview.currentFee.amount}
              today={preview.today}
            />
          </fieldset>
        ) : null}
        {preview.currentExtraFees
          .filter((extra) => extra.pendingLots > 0)
          .map((extra) => (
            <fieldset
              key={extra.id}
              className="rounded-xl border border-butter-ink/30 bg-butter/40 p-4"
              data-testid="import-extra-fee-choice"
            >
              <legend className="px-1 text-sm font-semibold">
                Cuota extraordinaria de {month} · {formatCOP(extra.amount)}
              </legend>
              <p className="mb-2 text-sm break-words whitespace-pre-line" data-testid="import-extra-fee-note">
                Nota: {extra.note}
              </p>
              <p className="mb-3 text-sm">{affects(extra.pendingLots)} No genera intereses de mora.</p>
              <FeeOptions
                label={`Cuota extraordinaria de ${formatCOP(extra.amount)}`}
                optionName={`${EXTRA_FEE_OPTION_FIELD}${extra.id}`}
                amountName={`${EXTRA_FEE_AMOUNT_FIELD}${extra.id}`}
                amount={extra.amount}
                today={preview.today}
              />
            </fieldset>
          ))}
      </form>
    </section>
  );
}
