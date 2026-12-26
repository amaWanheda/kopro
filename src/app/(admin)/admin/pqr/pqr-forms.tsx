"use client";

import { useState, useTransition } from "react";
import { Eye, EyeOff, Lock, Play, Send, Timer } from "lucide-react";

import { FormDialog, TextField } from "@/components/admin/form-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { PQR_BODY_MAX, PQR_MAX_RESPONSE_DAYS, PQR_MIN_RESPONSE_DAYS } from "@/config/pqr";
import { cn } from "@/lib/utils";

import { closePqrAction, postPqrMessageAction, savePqrSettingsAction, startPqrAction } from "./actions";

/** Plazo de respuesta del proyecto. Solo cambia la fecha límite de las PQR nuevas. */
export function PqrSettingsForm({ projectId, responseDays }: { projectId: string; responseDays: number }) {
  return (
    <FormDialog
      trigger={
        <Button variant="outline">
          <Timer /> Cambiar plazo
        </Button>
      }
      title="Plazo de respuesta"
      description="Días calendario para responder cada PQR, sin contar el día en que se crea. Las PQR ya creadas conservan su fecha límite."
      action={(data) => savePqrSettingsAction(projectId, data)}
    >
      <TextField
        label="Días para responder"
        name="responseDays"
        type="number"
        inputMode="numeric"
        min={PQR_MIN_RESPONSE_DAYS}
        max={PQR_MAX_RESPONSE_DAYS}
        defaultValue={responseDays}
        hint={`Entre ${PQR_MIN_RESPONSE_DAYS} y ${PQR_MAX_RESPONSE_DAYS} días.`}
      />
    </FormDialog>
  );
}

type Result = { ok: true } | { ok: false; error: string } | null;

function ErrorText({ result }: { result: Result }) {
  return result && !result.ok ? (
    <p role="alert" className="text-sm text-destructive">
      {result.error}
    </p>
  ) : null;
}

/** «Tramitar»: pasa una PQR recibida a «En trámite». */
export function StartPqrButton({ projectId, requestId }: { projectId: string; requestId: string }) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<Result>(null);
  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        variant="outline"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const response = await startPqrAction(projectId, requestId);
            setResult(response.ok ? { ok: true } : { ok: false, error: response.error });
          })
        }
      >
        <Play /> {pending ? "Guardando…" : "Tramitar"}
      </Button>
      <ErrorText result={result} />
    </div>
  );
}

/** Cerrar: pide confirmación (no se reabre). */
export function ClosePqrButton({ projectId, requestId }: { projectId: string; requestId: string }) {
  const [pending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<Result>(null);
  if (!confirming) {
    return (
      <Button variant="outline" onClick={() => setConfirming(true)}>
        <Lock /> Cerrar PQR
      </Button>
    );
  }
  return (
    <div role="group" aria-label="Confirmar cierre" className="flex flex-col gap-2 rounded-xl border p-3 text-sm">
      <p>Una PQR cerrada no se reabre ni admite mensajes. Si el residente necesita algo más, tendrá que crear otra.</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" onClick={() => setConfirming(false)} disabled={pending}>
          Volver
        </Button>
        <Button
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              const response = await closePqrAction(projectId, requestId);
              setResult(response.ok ? { ok: true } : { ok: false, error: response.error });
              if (response.ok) setConfirming(false);
            })
          }
        >
          {pending ? "Cerrando…" : "Sí, cerrar"}
        </Button>
      </div>
      <ErrorText result={result} />
    </div>
  );
}

/**
 * Redactor: respuesta al residente (la ve en el portal) o nota interna (nunca la
 * ve). Cada modo tiene su color y su texto; la respuesta pide confirmar antes de
 * enviarse, para que quede claro que el residente la verá.
 */
export function PqrComposer({ projectId, requestId }: { projectId: string; requestId: string }) {
  const [kind, setKind] = useState<"answer" | "note">("answer");
  const [body, setBody] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<Result>(null);
  const isAnswer = kind === "answer";

  function send() {
    const data = new FormData();
    data.set("body", body);
    startTransition(async () => {
      const response = await postPqrMessageAction(projectId, requestId, kind, data);
      if (response.ok) {
        setBody("");
        setConfirming(false);
        setResult({ ok: true });
      } else {
        setConfirming(false);
        setResult({ ok: false, error: response.error });
      }
    });
  }

  return (
    <section
      aria-label="Escribir"
      className={cn("flex flex-col gap-3 rounded-2xl border p-4", isAnswer ? "border-primary/40 bg-mint/30" : "border-dashed border-butter-ink/40 bg-butter/50")}
    >
      <div role="radiogroup" aria-label="Tipo de mensaje" className="flex flex-wrap gap-2">
        {(
          [
            ["answer", "Respuesta al residente", Eye],
            ["note", "Nota interna", EyeOff],
          ] as const
        ).map(([value, label, Icon]) => (
          <Button
            key={value}
            type="button"
            role="radio"
            aria-checked={kind === value}
            variant={kind === value ? "default" : "outline"}
            size="sm"
            onClick={() => {
              setKind(value);
              setConfirming(false);
            }}
          >
            <Icon /> {label}
          </Button>
        ))}
      </div>
      <p className="text-sm font-medium" data-testid="pqr-composer-visibility">
        {isAnswer
          ? "El residente verá esta respuesta en el portal y la PQR quedará «Respondida»."
          : "Solo la ve la administración. El residente nunca la ve ni sabe que existe."}
      </p>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`pqr-body-${requestId}`}>{isAnswer ? "Respuesta" : "Nota interna"}</Label>
        <Textarea
          id={`pqr-body-${requestId}`}
          value={body}
          onChange={(e) => {
            setBody(e.target.value);
            setConfirming(false);
          }}
          maxLength={PQR_BODY_MAX}
          rows={5}
        />
        <p className="text-xs text-muted-foreground">
          {body.length.toLocaleString("es-CO")} de {PQR_BODY_MAX.toLocaleString("es-CO")} caracteres. No se puede editar ni borrar después.
        </p>
      </div>
      {confirming ? (
        <div role="group" aria-label="Confirmar respuesta" className="flex flex-col gap-2 rounded-xl bg-background p-3 text-sm">
          <p className="font-semibold">El residente verá esta respuesta. ¿La envías?</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="ghost" onClick={() => setConfirming(false)} disabled={pending}>
              Volver
            </Button>
            <Button type="button" onClick={send} disabled={pending}>
              <Send /> {pending ? "Enviando…" : "Sí, enviar al residente"}
            </Button>
          </div>
        </div>
      ) : (
        <Button
          type="button"
          className="self-start"
          disabled={pending || body.trim() === ""}
          onClick={() => (isAnswer ? setConfirming(true) : send())}
        >
          {isAnswer ? <Send /> : <EyeOff />} {pending ? "Guardando…" : isAnswer ? "Enviar respuesta" : "Guardar nota interna"}
        </Button>
      )}
      {result?.ok ? (
        <p role="status" className="text-sm">
          {isAnswer ? "Respuesta enviada." : "Nota guardada."}
        </p>
      ) : null}
      <ErrorText result={result} />
    </section>
  );
}
