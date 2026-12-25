"use client";

import {
  createContext,
  use,
  useId,
  useState,
  useTransition,
  type FormEvent,
  type ReactNode,
} from "react";
import { TriangleAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { ActionResult } from "@/lib/action-result";
import type { ReviewNotice } from "@/lib/review-notice";

const FieldErrors = createContext<Record<string, string>>({});

export type { ReviewNotice };

/**
 * Formulario en un diálogo: valida el servidor y muestra el mensaje en cada campo.
 *
 * Con `review` (opcional), al guardar pide primero los avisos del cambio: sin
 * avisos guarda directamente; con avisos los muestra en el mismo diálogo, sin
 * perder lo escrito, con «Volver» y «Confirmar cambios». Cambiar un campo los
 * descarta y obliga a revisar de nuevo. `action` recibe los avisos confirmados.
 */
export function FormDialog<T>({
  trigger,
  title,
  description,
  submitLabel = "Guardar",
  action,
  review,
  children,
}: {
  trigger: ReactNode;
  title: string;
  description?: ReactNode;
  submitLabel?: string;
  action: (data: FormData, accepted: string[]) => Promise<ActionResult<T>>;
  review?: (data: FormData) => Promise<ActionResult<readonly ReviewNotice[]>>;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<{ message: string; fields: Record<string, string> } | null>(null);
  const [notices, setNotices] = useState<readonly ReviewNotice[] | null>(null);
  const [pending, startTransition] = useTransition();

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const accepted = [...new Set(notices?.map((n) => n.kind))];
    const mustReview = review !== undefined && notices === null;
    setError(null);
    startTransition(async () => {
      if (mustReview) {
        const reviewed = await review(data);
        if (!reviewed.ok) {
          setError({ message: reviewed.error, fields: reviewed.fields ?? {} });
          return;
        }
        if (reviewed.data.length > 0) {
          setNotices(reviewed.data);
          return;
        }
      }
      const result = await action(data, accepted);
      if (result.ok) {
        setOpen(false);
        setNotices(null);
      } else {
        // El servidor rechazó lo confirmado (p. ej. el lote cambió): hay que revisar de nuevo.
        setNotices(null);
        setError({ message: result.error, fields: result.fields ?? {} });
      }
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setError(null);
        setNotices(null);
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent {...(description ? {} : { "aria-describedby": undefined })}>
        <DialogTitle>{title}</DialogTitle>
        {description ? <DialogDescription>{description}</DialogDescription> : null}
        <form
          onSubmit={handleSubmit}
          // Cualquier cambio en un campo descarta los avisos ya mostrados.
          onChange={notices ? () => setNotices(null) : undefined}
          className="mt-5 flex flex-col gap-4"
          noValidate
          autoComplete="off"
        >
          <FieldErrors value={error?.fields ?? {}}>{children}</FieldErrors>
          {notices ? (
            <div role="note" aria-label="Revisa antes de guardar" className="rounded-xl bg-butter p-3 text-sm text-butter-ink">
              <p className="flex items-center gap-2 font-semibold">
                <TriangleAlert className="size-4 shrink-0" aria-hidden /> Revisa antes de guardar
              </p>
              <ul className="mt-1 flex flex-col gap-1">
                {notices.map((n, i) => (
                  // Puede haber varios avisos del mismo tipo (p. ej. un lote por aviso).
                  <li key={`${n.kind}-${i}`}>{n.message}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error.message}
            </p>
          ) : null}
          {/* Botones siempre a la vista: fijos al pie del diálogo cuando el contenido se desplaza. */}
          <div className="mt-2 flex justify-end gap-2 max-sm:sticky max-sm:bottom-0 max-sm:z-10 max-sm:-mx-5 max-sm:-mb-5 max-sm:border-t max-sm:bg-background max-sm:px-5 max-sm:py-3">
            {notices ? (
              <Button type="button" variant="ghost" onClick={() => setNotices(null)}>
                Volver
              </Button>
            ) : (
              <DialogClose asChild>
                <Button type="button" variant="ghost">
                  Cancelar
                </Button>
              </DialogClose>
            )}
            <Button type="submit" disabled={pending}>
              {pending ? "Guardando…" : notices ? "Confirmar cambios" : submitLabel}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type FieldProps = { label: string; name: string; hint?: string; className?: string };

function useField(name: string, hint: string | undefined) {
  const id = useId();
  const invalid = name in use(FieldErrors);
  return {
    id,
    hintId: `${id}-hint`,
    control: {
      id,
      name,
      "aria-invalid": invalid || undefined,
      "aria-describedby": hint ? `${id}-hint` : undefined,
    },
  };
}

function FieldFrame({
  id,
  hintId,
  label,
  hint,
  className,
  children,
}: Omit<FieldProps, "name"> & { id: string; hintId: string; children: ReactNode }) {
  return (
    <div className={className}>
      <div className="flex flex-col gap-2">
        <Label htmlFor={id}>{label}</Label>
        {children}
        {hint ? (
          <p id={hintId} className="text-xs text-muted-foreground">
            {hint}
          </p>
        ) : null}
      </div>
    </div>
  );
}

export function TextField({
  label,
  name,
  hint,
  className,
  ...props
}: FieldProps & Omit<React.ComponentProps<"input">, "name" | "className" | "id">) {
  const { id, hintId, control } = useField(name, hint);
  return (
    <FieldFrame id={id} hintId={hintId} label={label} hint={hint} className={className}>
      <Input {...props} {...control} />
    </FieldFrame>
  );
}

export function SelectField({
  label,
  name,
  hint,
  className,
  options,
  placeholder,
  defaultValue,
  onValueChange,
}: FieldProps & {
  options: readonly { value: string; label: string }[];
  /** Obliga a elegir: no hay opción marcada por defecto. */
  placeholder?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
}) {
  const { id, hintId, control } = useField(name, hint);
  return (
    <FieldFrame id={id} hintId={hintId} label={label} hint={hint} className={className}>
      <NativeSelect
        {...control}
        defaultValue={defaultValue ?? ""}
        onChange={onValueChange ? (e) => onValueChange(e.target.value) : undefined}
      >
        {placeholder ? (
          <option value="" disabled>
            {placeholder}
          </option>
        ) : null}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </NativeSelect>
    </FieldFrame>
  );
}

/** Con más opciones que esto, la lista de casillas muestra un buscador. */
const SEARCH_THRESHOLD = 6;

/**
 * Casillas de selección múltiple: cada marcada se envía como `name` (úsalo con
 * `FormData.getAll`). Con muchas opciones aparece un buscador; las que no
 * coinciden solo se ocultan, así que las marcadas se envían igual. `hidden`
 * oculta el campo y conserva lo marcado.
 */
export function CheckboxListField({
  label,
  name,
  hint,
  className,
  options,
  defaultValues = [],
  hidden = false,
}: FieldProps & {
  options: readonly { value: string; label: string }[];
  defaultValues?: readonly string[];
  hidden?: boolean;
}) {
  const id = useId();
  const invalid = name in use(FieldErrors);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase("es");
  const hintId = `${id}-hint`;
  return (
    <fieldset
      className={className}
      hidden={hidden}
      aria-invalid={invalid || undefined}
      aria-describedby={hint ? hintId : undefined}
    >
      <legend className="mb-2 text-sm leading-none font-medium">{label}</legend>
      {options.length > SEARCH_THRESHOLD ? (
        <Input
          type="search"
          aria-label={`Buscar en ${label.toLocaleLowerCase("es")}`}
          placeholder="Buscar…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="mb-2"
        />
      ) : null}
      <ul className="max-h-56 overflow-y-auto rounded-md border p-2">
        {options.map((o) => (
          <li key={o.value} hidden={needle !== "" && !o.label.toLocaleLowerCase("es").includes(needle)}>
            <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1.5 text-sm hover:bg-muted max-lg:min-h-11">
              <input
                type="checkbox"
                name={name}
                value={o.value}
                defaultChecked={defaultValues.includes(o.value)}
                className="size-4 accent-primary"
              />
              {o.label}
            </label>
          </li>
        ))}
        {options.length === 0 ? <li className="px-1 py-1.5 text-sm text-muted-foreground">No hay opciones.</li> : null}
      </ul>
      {hint ? (
        <p id={hintId} className="mt-2 text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </fieldset>
  );
}

/** Opciones de un select a partir de un mapa `valor → texto`. */
export function optionsOf<K extends string>(
  values: readonly K[],
  labels: Record<K, string>,
): { value: K; label: string }[] {
  return values.map((value) => ({ value, label: labels[value] }));
}
