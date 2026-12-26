import Link from "next/link";
import { ArrowUpRight, Lock } from "lucide-react";

import { SectionIcon } from "@/components/brand/section-icon";
import { toneClasses } from "@/components/brand/tone";
import { Badge } from "@/components/ui/badge";
import { type Area, COMING_SOON_LABEL, LOCAL_PREVIEW_LABEL, type SectionInfo, type SectionSlug } from "@/config/sections";
import { cn } from "@/lib/utils";

const CARD = "relative flex min-w-0 flex-col rounded-2xl border bg-card p-4";

/**
 * Cuadrícula de secciones: las disponibles enlazan; las próximas se ven
 * bloqueadas y sin enlace. `localPreview` (lo calcula el servidor con
 * `localPreviewSlugs`): las bloqueadas que se abren en la vista previa local.
 */
export function SectionGrid({
  area,
  sections,
  localPreview = [],
}: {
  area: Area;
  sections: readonly SectionInfo[];
  localPreview?: readonly SectionSlug[];
}) {
  return (
    <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
      {sections.map((s) => {
        const preview = s.status === "coming_soon" && localPreview.includes(s.slug);
        const available = s.status === "available" || preview;
        const body = (
          <>
            <div className="flex items-start justify-between">
              <span
                className={cn(
                  "grid size-10 place-items-center rounded-xl",
                  toneClasses[s.tone].bg,
                  toneClasses[s.tone].ink,
                  !available && "opacity-60 grayscale-[35%]",
                )}
              >
                <SectionIcon area={area} slug={s.slug} className="size-5" />
              </span>
              {available ? (
                <ArrowUpRight className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
              ) : (
                <Lock className="size-4 text-muted-foreground" aria-hidden="true" />
              )}
            </div>
            <p className={cn("mt-3 font-semibold", !available && "text-muted-foreground")}>{s.name}</p>
            <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{s.description}</p>
            {available && !preview ? null : (
              <Badge variant="outline" className="mt-3 text-[10px] whitespace-normal text-muted-foreground">
                {preview ? LOCAL_PREVIEW_LABEL : COMING_SOON_LABEL}
              </Badge>
            )}
          </>
        );
        return (
          <li key={s.slug} className="flex">
            {available ? (
              <Link
                href={s.href}
                className={cn(CARD, "group flex-1 transition-all hover:-translate-y-0.5 hover:shadow-md")}
              >
                {body}
              </Link>
            ) : (
              <div className={cn(CARD, "flex-1 bg-card/60")} aria-disabled="true">
                {body}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
