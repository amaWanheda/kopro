import { cacheLife } from "next/cache";
import Link from "next/link";

import { brand } from "@/config/brand";
import { DATA_POLICY_PATH } from "@/config/data-policy";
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
      <p className="mt-1">
        <Link href={DATA_POLICY_PATH} className="underline underline-offset-4 hover:text-primary">
          Política de tratamiento de datos personales
        </Link>
      </p>
    </footer>
  );
}
