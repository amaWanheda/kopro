"use client";

import { useId, useState } from "react";
import { CheckIcon, ChevronsUpDownIcon } from "lucide-react";

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export type LotOption = { id: string; blockNumber: string; lotNumber: string };

export const lotOptionLabel = (l: LotOption) => `Manzana ${l.blockNumber} · Lote ${l.lotNumber}`;

/** "4-12", "4 12", "mz 4 lote 12" o "manzana 4": todo se compara sin tildes ni signos. */
function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Selector con búsqueda de un lote. El valor viaja en un campo oculto `name`. */
export function LotCombobox({
  name,
  label,
  options,
  value,
  onChange,
}: {
  name: string;
  label: string;
  options: readonly LotOption[];
  value: string | null;
  onChange: (id: string) => void;
}) {
  const contentId = useId();
  const [open, setOpen] = useState(false);
  const selected = options.find((o) => o.id === value);

  return (
    <>
      <input type="hidden" name={name} value={value ?? ""} />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            role="combobox"
            aria-label={label}
            aria-expanded={open}
            aria-controls={contentId}
            className="flex h-11 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-xl border border-input bg-card px-3 text-base shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 md:text-sm"
          >
            <span className={cn("truncate", !selected && "text-muted-foreground")}>
              {selected ? lotOptionLabel(selected) : "Elige un lote"}
            </span>
            <ChevronsUpDownIcon className="size-4 shrink-0 opacity-50" />
          </button>
        </PopoverTrigger>
        <PopoverContent id={contentId} align="start" className="w-(--radix-popover-trigger-width) min-w-64 p-0">
          <Command
            defaultValue={value ?? undefined}
            filter={(_id, search, keywords) => {
              const query = normalize(search);
              return (keywords ?? []).some((k) => normalize(k).includes(query)) ? 1 : 0;
            }}
          >
            <CommandInput placeholder="Buscar: 4-12, manzana 4…" />
            <CommandList>
              <CommandEmpty>No hay lotes libres con ese número.</CommandEmpty>
              <CommandGroup>
                {options.map((option) => (
                  <CommandItem
                    key={option.id}
                    value={option.id}
                    keywords={[
                      lotOptionLabel(option),
                      `${option.blockNumber}-${option.lotNumber}`,
                      `mz ${option.blockNumber} lote ${option.lotNumber}`,
                    ]}
                    onSelect={() => {
                      onChange(option.id);
                      setOpen(false);
                    }}
                  >
                    <span className="min-w-0 flex-1">{lotOptionLabel(option)}</span>
                    <CheckIcon className={cn(option.id === value ? "opacity-100" : "opacity-0")} />
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </>
  );
}
