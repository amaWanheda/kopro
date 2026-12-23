import type { LucideIcon } from "lucide-react";

import { toneClasses } from "@/components/brand/tone";
import type { Tone } from "@/config/sections";
import { cn } from "@/lib/utils";

/** A partir de este largo (p. ej. «$100.000.000») el importe se ajusta al ancho de la tarjeta en el celular. */
const LONG_VALUE = 9;

export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone,
}: {
  label: string;
  value: string;
  hint?: string;
  icon: LucideIcon;
  tone: Tone;
}) {
  return (
    <div className={cn("@container min-w-0 rounded-2xl p-4 md:p-5", toneClasses[tone].bg)}>
      <div className="flex items-center justify-between gap-2">
        <p className={cn("text-xs font-semibold md:text-sm", toneClasses[tone].ink)}>{label}</p>
        <span className="grid size-8 shrink-0 place-items-center rounded-full bg-white/60">
          <Icon className={cn("size-4", toneClasses[tone].ink)} />
        </span>
      </div>
      <p
        className={cn(
          "mt-3 font-semibold tracking-tight md:text-3xl",
          value.length >= LONG_VALUE ? "text-[clamp(1rem,13cqi,1.5rem)] whitespace-nowrap" : "text-2xl",
        )}
      >
        {value}
      </p>
      {hint ? <p className="mt-1 text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
