import { cacheLife } from "next/cache";

import { brand } from "@/config/brand";
import { bogotaYear } from "@/lib/dates";
import { cn } from "@/lib/utils";

/** En caché para no impedir el prerender; se recalcula cada hora y así cambia con el año. */
async function getCurrentYear(): Promise<number> {
  "use cache";
  cacheLife("hours");
  return bogotaYear(new Date());
}

/** Pie de página común a los ingresos, el portal y el panel. */
export async function SiteFooter({ className }: { className?: string }) {
  return (
    <footer
      className={cn("border-t px-4 py-5 text-center text-xs text-muted-foreground", className)}
    >
      <p>
        © {await getCurrentYear()} {brand.copyrightHolder} Todos los derechos reservados.
      </p>
      <p className="mt-1">Desarrollado por {brand.developer}</p>
    </footer>
  );
}
