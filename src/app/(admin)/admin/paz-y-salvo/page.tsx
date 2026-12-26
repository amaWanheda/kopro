import Link from "next/link";
import { ChevronLeft, ChevronRight, Download, Search } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { LOT_STATUS_LABELS, PAGE_SIZE } from "@/config/lots";
import { EXPORT_ROLES, hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatDay, todayInBogota } from "@/lib/dates";
import { lotFiltersSchema } from "@/lib/validation/lot";
import { certificatePageSchema } from "@/lib/validation/peace-certificates";
import { requireProjectSession } from "@/server/auth/staff-session";
import { listBlocks, listLots } from "@/server/lots";
import { getSignerPreview, listCertificates } from "@/server/peace-certificates";
import { requireSection } from "@/server/sections";

import { SignerForm } from "./peace-forms";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Paz y salvo" };

export default async function PeaceCertificatesPage({ searchParams }: PageProps<"/admin/paz-y-salvo">) {
  requireSection("admin", "paz-y-salvo");
  const session = await requireProjectSession();
  const params = await searchParams;
  const { q, block, page: requested } = lotFiltersSchema.parse(params);
  const certificatePage = certificatePageSchema.parse(params.cpage);
  const today = todayInBogota();
  const db = getDb();
  const [{ rows, total, page }, blocks, certificates, signer] = await Promise.all([
    listLots(db, session, { q, block, page: requested }),
    listBlocks(db, session),
    listCertificates(db, session, certificatePage, today),
    getSignerPreview(db, session),
  ]);
  const lotPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const canWrite = hasRole(session.role, WRITE_ROLES);
  const canDownload = hasRole(session.role, EXPORT_ROLES);
  const href = (change: Record<string, number>) => {
    const next = new URLSearchParams();
    if (q) next.set("q", q);
    if (block) next.set("block", block);
    next.set("page", String(change.page ?? page));
    next.set("cpage", String(change.cpage ?? certificates.page));
    return `/admin/paz-y-salvo?${next}`;
  };

  return (
    <>
      <PageHeader title="Paz y salvo" description="Certificados de paz y salvo de los lotes que no deben nada hoy." />

      <Card className="mb-6">
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <CardTitle>Firmante</CardTitle>
          {canWrite ? <SignerForm projectId={session.projectId} hasSigner={signer !== null} /> : null}
        </CardHeader>
        <CardContent>
          {signer ? (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center" data-testid="peace-signer">
              {signer.imageDataUrl ? (
                // Vista previa en línea: la imagen nunca tiene una URL pública.
                // eslint-disable-next-line @next/next/no-img-element
                <img src={signer.imageDataUrl} alt="Firma" className="h-16 w-auto max-w-full rounded border bg-white object-contain p-1" />
              ) : null}
              <div className="min-w-0">
                <p className="font-semibold break-words">{signer.name}</p>
                <p className="text-sm text-muted-foreground break-words">{signer.title}</p>
              </div>
            </div>
          ) : (
            <p role="alert" className="text-sm text-muted-foreground" data-testid="peace-no-signer">
              Falta configurar el firmante (nombre, cargo e imagen de la firma). Sin él no se emiten certificados.
            </p>
          )}
        </CardContent>
      </Card>

      <h2 className="mb-3 text-lg font-semibold">Emitir para un lote</h2>
      <form method="get" action="/admin/paz-y-salvo" className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end" aria-label="Buscar lote">
        <div className="grid min-w-0 flex-1 gap-1.5">
          <Label htmlFor="peace-q">Manzana y lote</Label>
          <Input id="peace-q" name="q" defaultValue={q} placeholder="Ej.: 4-12" inputMode="text" />
        </div>
        <div className="grid min-w-0 gap-1.5 sm:w-44">
          <Label htmlFor="peace-block">Manzana</Label>
          <NativeSelect id="peace-block" name="block" defaultValue={block ?? ""}>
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

      <Card className="mb-4">
        <CardContent>
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No hay lotes con esa búsqueda.</p>
          ) : (
            <ul className="divide-y" aria-label="Lotes">
              {rows.map((lot) => (
                <li key={lot.id}>
                  <Link
                    href={`/admin/paz-y-salvo/${lot.id}`}
                    className="flex min-h-12 items-center justify-between gap-3 py-2 underline-offset-4 hover:underline"
                    data-testid="peace-lot"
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
      <Pager label="Páginas de lotes" page={page} pages={lotPages} href={(n) => href({ page: n })} />

      <h2 className="mt-8 mb-3 text-lg font-semibold">Certificados emitidos</h2>
      <Card>
        <CardContent>
          {certificates.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aún no se ha emitido ningún paz y salvo.</p>
          ) : (
            <ul className="divide-y" aria-label="Certificados emitidos">
              {certificates.rows.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3" data-testid="peace-certificate">
                  <div className="min-w-0">
                    <p className="font-medium">
                      No. {c.number} · Manzana {c.blockNumber} · Lote {c.lotNumber}
                    </p>
                    <p className="truncate text-sm text-muted-foreground">{c.residentName}</p>
                    <p className="text-xs text-muted-foreground">
                      Emitido el {formatDay(c.issuedOn)} · Vigente hasta el {formatDay(c.validUntil)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant={c.status === "valid" ? "mint" : "secondary"}>{c.status === "valid" ? "Vigente" : "Vencido"}</Badge>
                    {canDownload && c.status === "valid" ? (
                      <Button asChild variant="outline" size="sm">
                        <a href={`/admin/paz-y-salvo/certificados/${c.id}/descargar`} aria-label={`Descargar el paz y salvo No. ${c.number}`}>
                          <Download /> PDF
                        </a>
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <Pager label="Páginas de certificados" page={certificates.page} pages={certificates.pages} href={(n) => href({ cpage: n })} />
    </>
  );
}

function Pager({ label, page, pages, href }: { label: string; page: number; pages: number; href: (n: number) => string }) {
  if (pages <= 1) return null;
  return (
    <nav aria-label={label} className="mt-4 flex items-center justify-between gap-3 text-sm">
      {page > 1 ? (
        <Button asChild variant="outline" size="sm">
          <Link href={href(page - 1)}>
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
          <Link href={href(page + 1)}>
            Siguiente <ChevronRight />
          </Link>
        </Button>
      ) : (
        <span />
      )}
    </nav>
  );
}
