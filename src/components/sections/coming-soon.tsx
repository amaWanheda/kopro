import Link from "next/link";
import { ArrowLeft, Lock, Sparkles } from "lucide-react";

import { SectionIcon } from "@/components/brand/section-icon";
import { toneClasses } from "@/components/brand/tone";
import { Button } from "@/components/ui/button";
import { brand } from "@/config/brand";
import { type Area, COMING_SOON_LABEL, type SectionInfo } from "@/config/sections";
import { cn } from "@/lib/utils";

/**
 * Pantalla de una sección bloqueada para el cliente (`/{área}/secciones/{slug}`):
 * aún sin código, o con código pero sin habilitar en `SECTION_GATES`. Las
 * páginas de una sección cerrada llegan aquí con `requireSection`.
 */
export function ComingSoon({ area, section }: { area: Area; section: SectionInfo }) {
  const tone = toneClasses[section.tone];
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center py-10 text-center">
      <div className="relative">
        <span className={cn("grid size-20 place-items-center rounded-3xl", tone.bg, tone.ink)}>
          <SectionIcon area={area} slug={section.slug} className="size-9" />
        </span>
        <span className="absolute -right-2 -bottom-2 grid size-8 place-items-center rounded-full border-4 border-background bg-foreground text-background">
          <Lock className="size-3.5" />
        </span>
      </div>
      <h1 className="mt-6 text-3xl">{section.name}</h1>
      <p className="mt-2 text-muted-foreground">{section.description}</p>
      <div className="mt-6 flex items-center gap-2 rounded-full bg-lavender px-4 py-2 text-sm font-medium text-lavender-ink">
        <Sparkles className="size-4" />
        {COMING_SOON_LABEL} en {brand.name}
      </div>
      <Button asChild variant="ghost" className="mt-8">
        <Link href={`/${area}/secciones`}>
          <ArrowLeft /> Ver todas las secciones
        </Link>
      </Button>
    </div>
  );
}
