"use client";

import { useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from "react";
import { CheckIcon, ChevronsUpDownIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { ActionResult } from "@/lib/action-result";
import { cn } from "@/lib/utils";

/** Una página de resultados del servidor: como mucho unos pocos, y si hay más. */
export type SearchPage<T> = { items: T[]; more: boolean };
/** Lo elegido: el id que viaja en el formulario y el texto que se muestra. */
export type SearchValue = { id: string; label: string };

/** Espera tras la última tecla antes de buscar. */
const DEBOUNCE_MS = 250;
const NETWORK_ERROR = "No pudimos buscar. Revisa tu conexión.";

type State<T> =
  | { status: "loading" }
  | { status: "done"; page: SearchPage<T> }
  | { status: "error"; message: string };

/**
 * Buscador con selección (Command + Popover). Busca en el servidor mientras se
 * escribe, con una espera de 250 ms, e ignora las respuestas de búsquedas
 * anteriores que lleguen tarde. El valor elegido viaja en un campo oculto
 * `name` y siempre se ve en el botón, completo. Funciona con teclado (flechas,
 * Enter, Escape) y dentro de un diálogo.
 */
export function SearchCombobox<T>({
  name,
  label,
  placeholder,
  searchPlaceholder,
  emptyText,
  value,
  onChange,
  search,
  itemId,
  itemLabel,
  renderItem,
  exclude,
  maxLength = 60,
}: {
  name: string;
  /** Etiqueta accesible del botón. */
  label: string;
  /** Texto del botón sin nada elegido. */
  placeholder: string;
  searchPlaceholder: string;
  emptyText: string;
  value: SearchValue | null;
  onChange: (value: SearchValue, item: T) => void;
  search: (query: string) => Promise<ActionResult<SearchPage<T>>>;
  itemId: (item: T) => string;
  /** Texto que queda en el botón al elegirlo. */
  itemLabel: (item: T) => string;
  /** Contenido de cada resultado; por defecto, `itemLabel`. */
  renderItem?: (item: T) => ReactNode;
  /** Ids que no se ofrecen (p. ej. ya elegidos en otra fila). */
  exclude?: ReadonlySet<string>;
  maxLength?: number;
}) {
  const contentId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<State<T>>({ status: "loading" });
  // Cada búsqueda lleva un número: solo se muestra la respuesta de la última.
  const latest = useRef(0);

  const runSearch = useEffectEvent((text: string) => {
    const ticket = ++latest.current;
    search(text).then(
      (result) => {
        if (ticket !== latest.current) return;
        setState(result.ok ? { status: "done", page: result.data } : { status: "error", message: result.error });
      },
      () => {
        if (ticket === latest.current) setState({ status: "error", message: NETWORK_ERROR });
      },
    );
  });

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => runSearch(query), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [open, query, attempt]);

  function handleOpenChange(next: boolean) {
    setOpen(next);
    // Al cerrar, una respuesta pendiente ya no se muestra.
    latest.current++;
    if (next) setState({ status: "loading" });
  }

  const items = state.status === "done" ? state.page.items.filter((i) => !exclude?.has(itemId(i))) : [];

  return (
    <>
      <input type="hidden" name={name} value={value?.id ?? ""} />
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger asChild>
          <button
            type="button"
            role="combobox"
            aria-label={label}
            aria-expanded={open}
            aria-controls={contentId}
            aria-haspopup="listbox"
            className="flex min-h-11 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-xl border border-input bg-card px-3 py-2 text-left text-base shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 md:text-sm"
          >
            {/* El valor elegido se ve completo: puede ocupar dos líneas en móvil. */}
            <span className={cn("min-w-0 break-words", !value && "text-muted-foreground")}>
              {value ? value.label : placeholder}
            </span>
            <ChevronsUpDownIcon className="size-4 shrink-0 opacity-50" aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent id={contentId} align="start" className="w-(--radix-popover-trigger-width) min-w-64 p-0">
          {/* El servidor ya filtra: cmdk no vuelve a filtrar. */}
          <Command shouldFilter={false} loop>
            <CommandInput
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              maxLength={maxLength}
              value={query}
              onValueChange={(next) => {
                setQuery(next);
                setState({ status: "loading" });
              }}
            />
            <CommandList>
              <div aria-live="polite">
                {state.status === "loading" ? (
                  <p role="status" className="px-3 py-4 text-sm text-muted-foreground">
                    Buscando…
                  </p>
                ) : null}
                {state.status === "done" && items.length === 0 ? (
                  <p className="px-3 py-4 text-sm text-muted-foreground">{emptyText}</p>
                ) : null}
              </div>
              {state.status === "error" ? (
                <div role="alert" className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 text-sm">
                  <span className="text-destructive">{state.message}</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setState({ status: "loading" });
                      setAttempt((n) => n + 1);
                    }}
                  >
                    Reintentar
                  </Button>
                </div>
              ) : null}
              {items.length > 0 ? (
                <CommandGroup>
                  {items.map((item) => {
                    const id = itemId(item);
                    return (
                      <CommandItem
                        key={id}
                        value={id}
                        onSelect={() => {
                          onChange({ id, label: itemLabel(item) }, item);
                          setOpen(false);
                        }}
                      >
                        <span className="min-w-0 flex-1">{renderItem ? renderItem(item) : itemLabel(item)}</span>
                        <CheckIcon className={cn(id === value?.id ? "opacity-100" : "opacity-0")} aria-hidden />
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
              ) : null}
              {state.status === "done" && state.page.more ? (
                <p className="border-t px-3 py-2 text-xs text-muted-foreground">Hay más resultados, sigue escribiendo.</p>
              ) : null}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </>
  );
}
