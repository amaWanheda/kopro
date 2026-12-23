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

const FieldErrors = createContext<Record<string, string>>({});

/** Formulario en un diálogo: valida el servidor y muestra el mensaje en cada campo. */
export function FormDialog<T>({
  trigger,
  title,
  description,
  submitLabel = "Guardar",
  action,
  children,
}: {
  trigger: ReactNode;
  title: string;
  description?: ReactNode;
  submitLabel?: string;
  action: (data: FormData) => Promise<ActionResult<T>>;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<{ message: string; fields: Record<string, string> } | null>(null);
  const [pending, startTransition] = useTransition();

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setError(null);
    startTransition(async () => {
      const result = await action(data);
      if (result.ok) setOpen(false);
      else setError({ message: result.error, fields: result.fields ?? {} });
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setError(null);
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent {...(description ? {} : { "aria-describedby": undefined })}>
        <DialogTitle>{title}</DialogTitle>
        {description ? <DialogDescription>{description}</DialogDescription> : null}
        <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-4" noValidate autoComplete="off">
          <FieldErrors value={error?.fields ?? {}}>{children}</FieldErrors>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error.message}
            </p>
          ) : null}
          <div className="mt-2 flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="ghost">
                Cancelar
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending}>
              {pending ? "Guardando…" : submitLabel}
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
            <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1.5 text-sm hover:bg-muted">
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
