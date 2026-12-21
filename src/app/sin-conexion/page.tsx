import { WifiOff } from "lucide-react";

import { BrandLogo } from "@/components/brand/brand-logo";
import { SiteFooter } from "@/components/layout/site-footer";
import { Button } from "@/components/ui/button";
import { brand } from "@/config/brand";

export const metadata = { title: "Sin conexión" };

/**
 * Página que el service worker muestra cuando no hay internet. Es estática y no lleva datos
 * del residente: es lo único del portal que se guarda en el teléfono.
 */
export default function OfflinePage() {
  return (
    <div className="flex min-h-dvh flex-col">
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-8 text-center md:py-10">
        <BrandLogo variant="full" className="mx-auto" unoptimized />
        <div className="mt-6 rounded-[1.75rem] border bg-card p-6 shadow-xl shadow-primary/5 md:p-8">
          <span className="mx-auto grid size-12 place-items-center rounded-full bg-primary/10 text-primary">
            <WifiOff className="size-6" aria-hidden />
          </span>
          <h1 className="mt-4 text-2xl md:text-3xl">Sin conexión</h1>
          <p className="mt-3 text-sm text-muted-foreground">
            No tienes internet en este momento. Tu saldo y tus pagos solo se muestran con conexión, para que
            siempre veas la información al día.
          </p>
          <Button asChild className="mt-6 w-full">
            {/* Enlace normal: funciona aunque no cargue el JavaScript. */}
            <a href="/portal">Intentar de nuevo</a>
          </Button>
          <p className="mt-4 text-xs text-muted-foreground">{brand.name}</p>
        </div>
      </main>
      <SiteFooter />
    </div>
  );
}
