import Link from "next/link";
import { ArrowLeft, Lock, Sparkles } from "lucide-react";

import { moduleIcons } from "@/components/brand/module-icon";
import { toneClasses } from "@/components/brand/tone";
import { Button } from "@/components/ui/button";
import { LOCKED_MESSAGE, type ModuleInfo } from "@/config/modules";
import { cn } from "@/lib/utils";

/** Pantalla para un módulo no contratado. */
export function LockedModule({ module, backHref }: { module: ModuleInfo; backHref: string }) {
  const Icon = moduleIcons[module.key];
  const tone = toneClasses[module.tone];
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center py-10 text-center">
      <div className="relative">
        <span className={cn("grid size-20 place-items-center rounded-3xl", tone.bg, tone.ink)}>
          <Icon className="size-9" />
        </span>
        <span className="absolute -right-2 -bottom-2 grid size-8 place-items-center rounded-full border-4 border-background bg-foreground text-background">
          <Lock className="size-3.5" />
        </span>
      </div>
      <h1 className="mt-6 text-3xl font-medium">{module.name}</h1>
      <p className="mt-2 text-muted-foreground">{module.description}</p>
      <div className="mt-6 flex items-center gap-2 rounded-full bg-lavender px-4 py-2 text-sm font-medium text-lavender-ink">
        <Sparkles className="size-4" />
        {module.tier === "futuro" ? "Próximamente en Kopro" : LOCKED_MESSAGE}
      </div>
      <Button asChild variant="ghost" className="mt-8">
        <Link href={backHref}>
          <ArrowLeft /> Volver
        </Link>
      </Button>
    </div>
  );
}
