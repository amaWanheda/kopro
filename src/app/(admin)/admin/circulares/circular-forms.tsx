"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useId, useRef, useState, useTransition } from "react";
import { FileUp, Megaphone, Save, Trash2, Undo2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  CIRCULAR_BODY_MAX,
  CIRCULAR_PDF_MAX_BYTES,
  CIRCULAR_REASON_MAX,
  CIRCULAR_TITLE_MAX,
  type CircularAudience,
} from "@/config/circulars";

import {
  createCircularAction,
  deleteCircularAction,
  publishCircularAction,
  removeCircularPdfAction,
  updateCircularAction,
  withdrawCircularAction,
} from "./actions";

type Failure = { message: string; fields: Record<string, string> } | null;

function ErrorText({ message }: { message: string | null | undefined }) {
  return message ? (
    <p role="alert" className="text-sm text-destructive">
      {message}
    </p>
  ) : null;
}

export type CircularDraftValues = {
  id: string;
  title: string;
  body: string;
  audience: CircularAudience;
  blocks: string[];
  important: boolean;
};

/**
 * Borrador de una circular: título, texto, destinatarios (todo el proyecto o las
 * manzanas elegidas) e «Importante». Sin `initial` crea el borrador y lleva a su
 * detalle, donde se adjunta el PDF y se publica.
 */
export function CircularEditor({ projectId, blocks, initial }: { projectId: string; blocks: string[]; initial?: CircularDraftValues }) {
  const router = useRouter();
  const id = useId();
  const [audience, setAudience] = useState<CircularAudience>(initial?.audience ?? "project");
  const [bodyLength, setBodyLength] = useState(initial?.body.length ?? 0);
  const [failure, setFailure] = useState<Failure>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setFailure(null);
    setSaved(false);
    startTransition(async () => {
      if (initial) {
        const result = await updateCircularAction(projectId, initial.id, data);
        if (result.ok) setSaved(true);
        else setFailure({ message: result.error, fields: result.fields ?? {} });
      } else {
        const result = await createCircularAction(projectId, data);
        if (result.ok) router.push(`/admin/circulares/${result.data.id}`);
        else setFailure({ message: result.error, fields: result.fields ?? {} });
      }
    });
  }

  const fields = failure?.fields ?? {};
  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4" aria-label={initial ? "Editar borrador" : "Nueva circular"}>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-title`}>Título</Label>
        <Input
          id={`${id}-title`}
          name="title"
          defaultValue={initial?.title}
          maxLength={CIRCULAR_TITLE_MAX}
          autoComplete="off"
          aria-invalid={"title" in fields || undefined}
        />
        <ErrorText message={fields.title} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-body`}>Texto</Label>
        <Textarea
          id={`${id}-body`}
          name="body"
          defaultValue={initial?.body}
          maxLength={CIRCULAR_BODY_MAX}
          rows={10}
          onChange={(e) => setBodyLength(e.target.value.length)}
          aria-invalid={"body" in fields || undefined}
        />
        <p className="text-xs text-muted-foreground">
          {bodyLength.toLocaleString("es-CO")} de {CIRCULAR_BODY_MAX.toLocaleString("es-CO")} caracteres. Texto plano: se respetan los saltos de línea.
        </p>
        <ErrorText message={fields.body} />
      </div>
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-semibold">Destinatarios</legend>
        <label className="flex min-h-10 items-center gap-2 text-sm">
          <input
            type="radio"
            name="audience"
            value="project"
            checked={audience === "project"}
            onChange={() => setAudience("project")}
            className="size-4 accent-primary"
          />
          Todo el proyecto
        </label>
        <label className="flex min-h-10 items-center gap-2 text-sm">
          <input
            type="radio"
            name="audience"
            value="blocks"
            checked={audience === "blocks"}
            onChange={() => setAudience("blocks")}
            className="size-4 accent-primary"
          />
          Solo algunas manzanas
        </label>
        {audience === "blocks" ? (
          blocks.length === 0 ? (
            <p className="text-sm text-muted-foreground">El proyecto aún no tiene lotes.</p>
          ) : (
            <div role="group" aria-label="Manzanas" className="grid grid-cols-3 gap-2 sm:grid-cols-6">
              {blocks.map((block) => (
                <label key={block} className="flex min-h-10 items-center gap-2 rounded-lg border px-3 text-sm">
                  <input
                    type="checkbox"
                    name="blocks"
                    value={block}
                    defaultChecked={initial?.blocks.includes(block)}
                    className="size-4 accent-primary"
                  />
                  Manzana {block}
                </label>
              ))}
            </div>
          )
        ) : null}
        <ErrorText message={fields.blocks ?? fields.audience} />
      </fieldset>
      <label className="flex min-h-10 items-center gap-2 text-sm">
        <input type="checkbox" name="important" defaultChecked={initial?.important} className="size-4 accent-primary" />
        Marcar como «Importante» (se destaca en el portal)
      </label>
      <ErrorText message={failure && Object.keys(fields).length === 0 ? failure.message : null} />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>
          <Save /> {pending ? "Guardando…" : initial ? "Guardar cambios" : "Crear borrador"}
        </Button>
        {saved ? (
          <p role="status" className="text-sm">
            Borrador guardado.
          </p>
        ) : null}
      </div>
    </form>
  );
}

/**
 * PDF del borrador: se sube por la ruta `adjunto` (no por una server action).
 * El navegador avisa antes si pesa más de 4 MB; el servidor lo vuelve a comprobar.
 */
export function CircularPdfUploader({ projectId, circularId, hasPdf }: { projectId: string; circularId: string; hasPdf: boolean }) {
  const router = useRouter();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function upload(file: File) {
    setError(null);
    if (file.size > CIRCULAR_PDF_MAX_BYTES) {
      setError("El PDF puede pesar máximo 4 MB.");
      return;
    }
    startTransition(async () => {
      try {
        const response = await fetch(`/admin/circulares/${circularId}/adjunto`, {
          method: "POST",
          body: file,
          headers: { "Content-Type": "application/pdf", "X-File-Name": encodeURIComponent(file.name), "X-Project-Id": projectId },
        });
        const result = (await response.json().catch(() => null)) as { ok: boolean; error?: string } | null;
        if (!response.ok || !result?.ok) setError(result?.error ?? "No pudimos subir el PDF. Intenta de nuevo.");
        else router.refresh();
      } catch {
        setError("No pudimos subir el PDF. Revisa tu conexión e intenta de nuevo.");
      }
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <label
          htmlFor={`${id}-pdf`}
          className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-xl border border-dashed px-4 text-sm font-semibold"
        >
          <FileUp className="size-4" aria-hidden /> {pending ? "Subiendo…" : hasPdf ? "Cambiar PDF" : "Adjuntar PDF"}
        </label>
        <input
          ref={input}
          id={`${id}-pdf`}
          type="file"
          accept="application/pdf,.pdf"
          className="sr-only"
          disabled={pending}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) upload(file);
          }}
        />
        {hasPdf ? (
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const result = await removeCircularPdfAction(projectId, circularId);
                if (!result.ok) setError(result.error);
              })
            }
          >
            <Trash2 /> Quitar PDF
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">Opcional. Un solo PDF de máximo 4 MB. Después de publicar no se puede cambiar.</p>
      <ErrorText message={error} />
    </div>
  );
}

/** Publicar: pide confirmación y dice a cuántos lotes con residente llega. */
export function PublishCircularButton({ projectId, circularId, recipients }: { projectId: string; circularId: string; recipients: number }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  if (!confirming) {
    return (
      <Button onClick={() => setConfirming(true)}>
        <Megaphone /> Publicar
      </Button>
    );
  }
  return (
    <div role="group" aria-label="Confirmar publicación" className="flex flex-col gap-2 rounded-xl border p-3 text-sm">
      <p className="font-semibold" data-testid="circular-recipients">
        Llegará a {recipients.toLocaleString("es-CO")} {recipients === 1 ? "lote con residente" : "lotes con residente"}.
      </p>
      <p>Recibirá el siguiente número del proyecto. Después de publicarla no se puede editar ni borrar: si tiene un error, tendrás que retirarla y publicar otra.</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" onClick={() => setConfirming(false)} disabled={pending}>
          Volver
        </Button>
        <Button
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              const result = await publishCircularAction(projectId, circularId);
              if (!result.ok) setError(result.error);
            })
          }
        >
          <Megaphone /> {pending ? "Publicando…" : "Sí, publicar"}
        </Button>
      </div>
      <ErrorText message={error} />
    </div>
  );
}

/** Borrar el borrador (con su PDF). Pide confirmación. */
export function DeleteCircularButton({ projectId, circularId }: { projectId: string; circularId: string }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  if (!confirming) {
    return (
      <Button variant="outline" onClick={() => setConfirming(true)}>
        <Trash2 /> Borrar borrador
      </Button>
    );
  }
  return (
    <div role="group" aria-label="Confirmar borrado" className="flex flex-col gap-2 rounded-xl border p-3 text-sm">
      <p>El borrador y su PDF se borrarán. No se puede deshacer.</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" onClick={() => setConfirming(false)} disabled={pending}>
          Volver
        </Button>
        <Button
          variant="destructive"
          disabled={pending}
          onClick={() =>
            startTransition(async () => {
              const result = await deleteCircularAction(projectId, circularId);
              if (result.ok) router.push("/admin/circulares");
              else setError(result.error);
            })
          }
        >
          {pending ? "Borrando…" : "Sí, borrar"}
        </Button>
      </div>
      <ErrorText message={error} />
    </div>
  );
}

/** Retirar una publicada: motivo obligatorio. Deja de verse en el portal y no se vuelve a publicar. */
export function WithdrawCircularButton({ projectId, circularId }: { projectId: string; circularId: string }) {
  const id = useId();
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  if (!confirming) {
    return (
      <Button variant="outline" onClick={() => setConfirming(true)}>
        <Undo2 /> Retirar
      </Button>
    );
  }
  return (
    <form
      aria-label="Retirar circular"
      noValidate
      className="flex flex-col gap-2 rounded-xl border p-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData();
        data.set("reason", reason);
        startTransition(async () => {
          const result = await withdrawCircularAction(projectId, circularId, data);
          if (!result.ok) setError(result.error);
        });
      }}
    >
      <p>La circular dejará de verse en el portal y no se puede volver a publicar. Si hace falta, publica otra con la corrección.</p>
      <Label htmlFor={`${id}-reason`}>Motivo del retiro (solo lo ve la administración)</Label>
      <Textarea id={`${id}-reason`} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={CIRCULAR_REASON_MAX} rows={3} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="ghost" onClick={() => setConfirming(false)} disabled={pending}>
          Volver
        </Button>
        <Button type="submit" disabled={pending || reason.trim() === ""}>
          <Undo2 /> {pending ? "Retirando…" : "Sí, retirar"}
        </Button>
      </div>
      <ErrorText message={error} />
    </form>
  );
}
