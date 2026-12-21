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

type Option = { id: string; name: string };

/** Sin tildes ni mayúsculas: "jardin" encuentra "Jardín". */
function normalize(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

export function ProjectCombobox({
  id,
  options,
  value,
  onChange,
  invalid,
}: {
  id: string;
  options: readonly Option[];
  value: string | null;
  onChange: (id: string) => void;
  invalid?: boolean;
}) {
  const contentId = useId();
  const [open, setOpen] = useState(false);
  const selected = options.find((o) => o.id === value);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-controls={contentId}
          aria-invalid={invalid ? true : undefined}
          className="flex h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-input bg-card px-4 text-base shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 aria-invalid:border-destructive md:text-sm"
        >
          <span className={cn("truncate", !selected && "text-muted-foreground")}>
            {selected?.name ?? "Elige tu proyecto"}
          </span>
          <ChevronsUpDownIcon className="size-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        id={contentId}
        align="start"
        className="w-(--radix-popover-trigger-width) p-0"
      >
        {/* El valor es el id (puede haber nombres repetidos), pero se busca solo por nombre. */}
        <Command
          defaultValue={value ?? undefined}
          filter={(_id, search, keywords) =>
            normalize(keywords?.join(" ") ?? "").includes(normalize(search)) ? 1 : 0
          }
        >
          <CommandInput placeholder="Buscar proyecto…" />
          <CommandList>
            <CommandEmpty>No encontramos ese proyecto.</CommandEmpty>
            <CommandGroup>
              {options.map((option) => (
                <CommandItem
                  key={option.id}
                  value={option.id}
                  keywords={[option.name]}
                  onSelect={() => {
                    onChange(option.id);
                    setOpen(false);
                  }}
                >
                  <span className="min-w-0 flex-1">{option.name}</span>
                  <CheckIcon className={cn(option.id === value ? "opacity-100" : "opacity-0")} />
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
