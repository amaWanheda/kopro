import { FileArchive, FileDown, FileSpreadsheet } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { getDb } from "@/db/client";
import { formatDay } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import { cn } from "@/lib/utils";
import { requireResidentSession } from "@/server/auth/resident-session";
import { downloadHref, listResidentDocuments } from "@/server/invoicing/downloads";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Mis facturas" };

const BASE = "/portal/facturas/descargar";
const LINK = "inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-primary underline-offset-2 hover:underline lg:min-h-0";

export default async function PortalInvoicesPage() {
  const session = await requireResidentSession();
  const documents = await listResidentDocuments(getDb(), session);

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Mis facturas"
        description="Facturas electrónicas y notas crédito de tu lote, validadas por la DIAN. Descarga el PDF o el ZIP con el XML."
      />
      <Card className="py-2">
        <CardContent className="px-2 md:px-3">
          {documents.length === 0 ? (
            <p className="px-2 py-6 text-center text-sm text-muted-foreground">Aún no tienes facturas electrónicas.</p>
          ) : (
            <ul className="divide-y" aria-label="Facturas y notas crédito">
              {documents.map((d) => {
                const isInvoice = d.kind === "invoice";
                const name = `${isInvoice ? "Factura" : "Nota crédito"} ${d.number}`;
                return (
                  <li key={`${d.kind}-${d.id}`} className="flex items-center gap-3 px-2 py-4">
                    <span
                      className={cn(
                        "grid size-11 shrink-0 place-items-center rounded-2xl",
                        isInvoice ? "bg-butter text-butter-ink" : "bg-rose text-rose-ink",
                      )}
                    >
                      <FileSpreadsheet className="size-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold">{name}</p>
                      <p className="text-xs text-muted-foreground">
                        {d.issueDate ? formatDay(d.issueDate) : ""}
                        {d.invoiceNumber ? ` · De la factura ${d.invoiceNumber}` : ""}
                      </p>
                      <div className="flex flex-wrap gap-x-4">
                        <a href={downloadHref(BASE, d.kind, d.id, "pdf")} download className={LINK} aria-label={`Descargar el PDF de la ${name}`}>
                          <FileDown className="size-3.5" /> PDF
                        </a>
                        <a href={downloadHref(BASE, d.kind, d.id, "zip")} download className={LINK} aria-label={`Descargar el ZIP de la ${name}`}>
                          <FileArchive className="size-3.5" /> ZIP
                        </a>
                      </div>
                    </div>
                    <span className="font-semibold">{isInvoice ? formatCOP(d.total) : `−${formatCOP(d.total)}`}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
