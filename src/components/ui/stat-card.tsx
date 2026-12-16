import type { LucideIcon } from "lucide-react";

import { toneClasses } from "@/components/brand/tone";
import type { Tone } from "@/config/modules";
import { cn } from "@/lib/utils";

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
    <div className={cn("rounded-2xl p-4 md:p-5", toneClasses[tone].bg)}>
      <div className="flex items-center justify-between">
        <p className={cn("text-xs font-semibold md:text-sm", toneClasses[tone].ink)}>{label}</p>
        <span className="grid size-8 place-items-center rounded-full bg-white/60">
          <Icon className={cn("size-4", toneClasses[tone].ink)} />
        </span>
      </div>
      <p className="mt-3 font-serif text-2xl font-semibold tracking-tight md:text-3xl">{value}</p>
      {hint ? <p className="mt-1 text-xs text-foreground/60">{hint}</p> : null}
    </div>
  );
}
