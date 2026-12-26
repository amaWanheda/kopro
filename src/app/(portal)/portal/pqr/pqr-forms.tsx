"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useId, useState, useTransition } from "react";
import { ImagePlus, Send, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { PQR_BODY_MAX, PQR_MAX_PHOTOS, PQR_PORTAL_NOTICE, PQR_SUBJECT_MAX, PQR_TYPE_LABELS, PQR_TYPES } from "@/config/pqr";
import { shrinkToJpeg } from "@/lib/pqr-photo-client";

import { createPqrAction, replyPqrAction } from "./actions";

type Failure = { message: string; fields: Record<string, string> } | null;

function FieldError({ id, error }: { id: string; error: string | undefined }) {
  return error ? (
    <p id={id} className="text-sm text-destructive">
      {error}
    </p>
  ) : null;
}

/** Nueva PQR: tipo, asunto, descripción y hasta 3 fotos, reducidas a JPEG en el navegador antes de enviarlas. */
export function CreatePqrForm() {
  const router = useRouter();
  const id = useId();
  const [photos, setPhotos] = useState<{ file: File; url: string }[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [failure, setFailure] = useState<Failure>(null);
  const [pending, startTransition] = useTransition();

  async function addPhotos(list: FileList | null) {
    if (!list || list.length === 0) return;
    const room = PQR_MAX_PHOTOS - photos.length;
    const chosen = [...list].slice(0, room);
    setPreparing(true);
    setFailure(null);
    try {
      const ready = await Promise.all(chosen.map(shrinkToJpeg));
      setPhotos((current) => [...current, ...ready.map((file) => ({ file, url: URL.createObjectURL(file) }))].slice(0, PQR_MAX_PHOTOS));
      if (list.length > room) setFailure({ message: `Puedes adjuntar máximo ${PQR_MAX_PHOTOS} fotos.`, fields: {} });
    } catch {
      setFailure({ message: "No pudimos leer una de las fotos. Prueba con otra imagen.", fields: { photos: "No pudimos leer la foto." } });
    } finally {
      setPreparing(false);
    }
  }

  function removePhoto(index: number) {
    setPhotos((current) => {
      const removed = current[index];
      if (removed) URL.revokeObjectURL(removed.url);
      return current.filter((_, i) => i !== index);
    });
  }

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData();
    for (const name of ["type", "subject", "description"]) data.set(name, String(new FormData(form).get(name) ?? ""));
    for (const p of photos) data.append("photos", p.file);
    setFailure(null);
    startTransition(async () => {
      const result = await createPqrAction(data);
      if (result.ok) {
        for (const p of photos) URL.revokeObjectURL(p.url);
        router.push(`/portal/pqr/${result.data.id}?enviada=1`);
      } else {
        setFailure({ message: result.error, fields: result.fields ?? {} });
      }
    });
  }

  const fields = failure?.fields ?? {};
  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4" aria-label="Nueva PQR">
      <div className="grid gap-2">
        <Label htmlFor={`${id}-type`}>Tipo</Label>
        <NativeSelect id={`${id}-type`} name="type" defaultValue="" aria-invalid={"type" in fields || undefined}>
          <option value="" disabled>
            Elige una opción
          </option>
          {PQR_TYPES.map((t) => (
            <option key={t} value={t}>
              {PQR_TYPE_LABELS[t]}
            </option>
          ))}
        </NativeSelect>
        <FieldError id={`${id}-type-error`} error={fields.type} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-subject`}>Asunto</Label>
        <Input id={`${id}-subject`} name="subject" maxLength={PQR_SUBJECT_MAX} autoComplete="off" aria-invalid={"subject" in fields || undefined} />
        <FieldError id={`${id}-subject-error`} error={fields.subject} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-description`}>Descripción</Label>
        <Textarea id={`${id}-description`} name="description" maxLength={PQR_BODY_MAX} rows={6} aria-invalid={"description" in fields || undefined} />
        <p className="text-xs text-muted-foreground">Máximo {PQR_BODY_MAX.toLocaleString("es-CO")} caracteres. Lo que envíes no se puede editar ni borrar.</p>
        <FieldError id={`${id}-description-error`} error={fields.description} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-photos`}>Fotos (opcional)</Label>
        {photos.length > 0 ? (
          <ul className="grid grid-cols-3 gap-2" aria-label="Fotos adjuntas">
            {photos.map((p, i) => (
              <li key={p.url} className="relative">
                {/* Vista previa local (blob:), aún sin enviar. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={p.url} alt={`Foto ${i + 1}`} className="aspect-square w-full rounded-xl border object-cover" />
                <Button
                  type="button"
                  size="icon"
                  variant="secondary"
                  className="absolute top-1 right-1 size-8"
                  aria-label={`Quitar la foto ${i + 1}`}
                  onClick={() => removePhoto(i)}
                >
                  <X />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        {photos.length < PQR_MAX_PHOTOS ? (
          <label
            htmlFor={`${id}-photos`}
            className="flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed px-4 text-sm font-semibold"
          >
            <ImagePlus className="size-4" aria-hidden /> {preparing ? "Preparando fotos…" : "Agregar fotos"}
          </label>
        ) : null}
        <input
          id={`${id}-photos`}
          type="file"
          accept="image/*"
          multiple
          className="sr-only"
          disabled={preparing || photos.length >= PQR_MAX_PHOTOS}
          onChange={(e) => {
            void addPhotos(e.currentTarget.files);
            e.currentTarget.value = "";
          }}
        />
        <p className="text-xs text-muted-foreground">Hasta {PQR_MAX_PHOTOS} fotos. Solo se pueden adjuntar ahora, al crear la PQR.</p>
        <FieldError id={`${id}-photos-error`} error={fields.photos} />
      </div>
      {failure ? (
        <p role="alert" className="text-sm text-destructive">
          {failure.message}
        </p>
      ) : null}
      <Button type="submit" className="self-start" disabled={pending || preparing}>
        <Send /> {pending ? "Enviando…" : "Enviar PQR"}
      </Button>
      <p className="text-xs text-muted-foreground">{PQR_PORTAL_NOTICE}</p>
    </form>
  );
}

/** El residente vuelve a escribir en su PQR. */
export function ReplyPqrForm({ requestId }: { requestId: string }) {
  const id = useId();
  const [body, setBody] = useState("");
  const [result, setResult] = useState<{ ok: true } | { ok: false; error: string } | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <form
      noValidate
      aria-label="Responder"
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData();
        data.set("body", body);
        startTransition(async () => {
          const response = await replyPqrAction(requestId, data);
          if (response.ok) {
            setBody("");
            setResult({ ok: true });
          } else {
            setResult({ ok: false, error: response.error });
          }
        });
      }}
    >
      <Label htmlFor={`${id}-body`}>Escribir a la administración</Label>
      <Textarea id={`${id}-body`} value={body} onChange={(e) => setBody(e.target.value)} maxLength={PQR_BODY_MAX} rows={4} />
      <Button type="submit" className="self-start" disabled={pending || body.trim() === ""}>
        <Send /> {pending ? "Enviando…" : "Enviar"}
      </Button>
      {result?.ok ? (
        <p role="status" className="text-sm">
          Mensaje enviado. {PQR_PORTAL_NOTICE}
        </p>
      ) : null}
      {result && !result.ok ? (
        <p role="alert" className="text-sm text-destructive">
          {result.error}
        </p>
      ) : null}
    </form>
  );
}
