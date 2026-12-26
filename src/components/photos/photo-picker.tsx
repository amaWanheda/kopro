"use client";

import { useEffect, useState } from "react";
import { ImagePlus, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { shrinkToJpeg } from "@/lib/photo-client";

export type PickedPhoto = { file: File; url: string };

/**
 * Selector de fotos: cada una se reduce a JPEG en el navegador (`shrinkToJpeg`)
 * antes de enviarse; el servidor lo vuelve a comprobar. Controlado: el padre
 * guarda la lista y la envía como `photos` en su `FormData`.
 */
export function PhotoPicker({
  id,
  label,
  hint,
  max,
  photos,
  onChange,
  error,
}: {
  id: string;
  label: string;
  hint: string;
  max: number;
  photos: PickedPhoto[];
  onChange: (next: PickedPhoto[]) => void;
  error?: string | undefined;
}) {
  const [preparing, setPreparing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // Libera las vistas previas al desmontar.
  useEffect(() => () => photos.forEach((p) => URL.revokeObjectURL(p.url)), []); // eslint-disable-line react-hooks/exhaustive-deps

  async function add(list: FileList | null) {
    if (!list || list.length === 0) return;
    const room = max - photos.length;
    const chosen = [...list].slice(0, room);
    setPreparing(true);
    setProblem(null);
    try {
      const ready = await Promise.all(chosen.map(shrinkToJpeg));
      onChange([...photos, ...ready.map((file) => ({ file, url: URL.createObjectURL(file) }))].slice(0, max));
      if (list.length > room) setProblem(`Puedes adjuntar máximo ${max} fotos.`);
    } catch {
      setProblem("No pudimos leer una de las fotos. Prueba con otra imagen.");
    } finally {
      setPreparing(false);
    }
  }

  function remove(index: number) {
    const removed = photos[index];
    if (removed) URL.revokeObjectURL(removed.url);
    onChange(photos.filter((_, i) => i !== index));
  }

  const message = problem ?? error;
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{label}</Label>
      {photos.length > 0 ? (
        <ul className="grid grid-cols-3 gap-2" aria-label={label}>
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
                onClick={() => remove(i)}
              >
                <X />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {photos.length < max ? (
        <label
          htmlFor={id}
          className="flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed px-4 text-sm font-semibold"
        >
          <ImagePlus className="size-4" aria-hidden /> {preparing ? "Preparando fotos…" : "Agregar fotos"}
        </label>
      ) : null}
      <input
        id={id}
        type="file"
        accept="image/*"
        multiple
        className="sr-only"
        disabled={preparing || photos.length >= max}
        onChange={(e) => {
          void add(e.currentTarget.files);
          e.currentTarget.value = "";
        }}
      />
      <p className="text-xs text-muted-foreground">{hint}</p>
      {message ? <p className="text-sm text-destructive">{message}</p> : null}
    </div>
  );
}
