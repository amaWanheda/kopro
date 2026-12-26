import Link from "next/link";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { LOT_STATUS_LABELS, PAGE_SIZE } from "@/config/lots";
import { getDb } from "@/db/client";
import { lotFiltersSchema } from "@/lib/validation/lot";
import { requireProjectSession } from "@/server/auth/staff-session";
import { listBlocks, listLots } from "@/server/lots";
import { requireSection } from "@/server/sections";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Estado de cuenta" };

export default async function AccountStatementsPage({ searchParams }: PageProps<"/admin/estado-de-cuenta">) {
  requireSection("admin", "estado-de-cuenta");
  const session = await requireProjectSession();
  const { q, block, page: requested } = lotFiltersSchema.parse(await searchParams);
  const filters = { q, block, page: requested };
  const db = getDb();
  const [{ rows, total, page }, blocks] = await Promise.all([listLots(db, session, filters), listBlocks(db, session)]);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pageHref = (n: number) => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (block) params.set("block", block);
    params.set("page", String(n));
    return `/admin/estado-de-cuenta?${params}`;
  };

  return (
    <>
      <PageHeader title="Estado de cuenta" description="Busca un lote para ver y descargar su estado de cuenta." />

      <form method="get" action="/admin/estado-de-cuenta" className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end" aria-label="Buscar lote">
        <div className="grid min-w-0 flex-1 gap-1.5">
          <Label htmlFor="statement-q">Manzana y lote</Label>
          <Input id="statement-q" name="q" defaultValue={q} placeholder="Ej.: 4-12" inputMode="text" />
        </div>
        <div className="grid min-w-0 gap-1.5 sm:w-44">
          <Label htmlFor="statement-block">Manzana</Label>
          <NativeSelect id="statement-block" name="block" defaultValue={block ?? ""}>
            <option value="">Todas</option>
            {blocks.map((b) => (
              <option key={b} value={b}>
                Manzana {b}
              </option>
            ))}
          </NativeSelect>
        </div>
        <Button type="submit">
          <Search /> Buscar
        </Button>
      </form>

      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No hay lotes con esa búsqueda.</p>
          ) : (
            <ul className="divide-y" aria-label="Lotes">
              {rows.map((lot) => (
                <li key={lot.id}>
                  <Link
                    href={`/admin/estado-de-cuenta/${lot.id}`}
                    className="flex min-h-12 items-center justify-between gap-3 py-2 underline-offset-4 hover:underline"
                    data-testid="statement-lot"
                  >
                    <span className="min-w-0">
                      <span className="font-medium">
                        Manzana {lot.blockNumber} · Lote {lot.lotNumber}
                      </span>
                      {lot.residentName ? <span className="block truncate text-xs text-muted-foreground">{lot.residentName}</span> : null}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">{LOT_STATUS_LABELS[lot.status]}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {pages > 1 ? (
        <nav aria-label="Páginas" className="mt-4 flex items-center justify-between gap-3 text-sm">
          {page > 1 ? (
            <Button asChild variant="outline" size="sm">
              <Link href={pageHref(page - 1)}>
                <ChevronLeft /> Anterior
              </Link>
            </Button>
          ) : (
            <span />
          )}
          <span className="text-muted-foreground">
            Página {page} de {pages}
          </span>
          {page < pages ? (
            <Button asChild variant="outline" size="sm">
              <Link href={pageHref(page + 1)}>
                Siguiente <ChevronRight />
              </Link>
            </Button>
          ) : (
            <span />
          )}
        </nav>
      ) : null}
    </>
  );
}
