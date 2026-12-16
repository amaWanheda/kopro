import Link from "next/link";
import { ArrowUpRight, Lock } from "lucide-react";

import { moduleIcons } from "@/components/brand/module-icon";
import { toneClasses } from "@/components/brand/tone";
import { Badge } from "@/components/ui/badge";
import { LOCKED_MESSAGE, MODULES, type ModuleKey } from "@/config/modules";
import { cn } from "@/lib/utils";

const PAYMENTS_HREF = { admin: "/admin/pagos", portal: "/portal/pagar" } as const;

/** Cuadrícula de módulos: los activos enlazan, los no contratados se ven bloqueados. */
export function ModuleGrid({
  section,
  modules,
  enabled,
}: {
  section: "admin" | "portal";
  modules: readonly ModuleKey[];
  enabled: readonly ModuleKey[];
}) {
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
      {modules.map((key) => {
        const m = MODULES[key];
        const Icon = moduleIcons[key];
        const active = enabled.includes(key);
        const href =
          key === "payments" && active
            ? PAYMENTS_HREF[section]
            : `/${section}/modulos/${m.slug}`;
        return (
          <Link
            key={key}
            href={href}
            className={cn(
              "group relative flex min-w-0 flex-col rounded-2xl border bg-card p-4 transition-all hover:-translate-y-0.5 hover:shadow-md",
              !active && "bg-card/60",
            )}
          >
            <div className="flex items-start justify-between">
              <span
                className={cn(
                  "grid size-10 place-items-center rounded-xl",
                  toneClasses[m.tone].bg,
                  toneClasses[m.tone].ink,
                  !active && "opacity-60 grayscale-[35%]",
                )}
              >
                <Icon className="size-5" />
              </span>
              {active ? (
                <ArrowUpRight className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
              ) : (
                <Lock className="size-4 text-muted-foreground" aria-hidden="true" />
              )}
            </div>
            <p className={cn("mt-3 font-semibold", !active && "text-muted-foreground")}>{m.name}</p>
            <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{m.description}</p>
            {!active ? (
              <Badge variant="outline" className="mt-3 text-[10px] whitespace-normal text-muted-foreground">
                {m.tier === "futuro" ? "Próximamente" : LOCKED_MESSAGE}
              </Badge>
            ) : null}
          </Link>
        );
      })}
    </div>
  );
}
