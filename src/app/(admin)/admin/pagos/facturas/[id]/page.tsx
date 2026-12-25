import { ArrowLeft, FileArchive, FileDown } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CREDIT_NOTE_ORIGIN_LABELS, DIAN_STATUS_LABELS } from "@/config/invoicing";
import { getDb } from "@/db/client";
import { formatDateTime, formatDay } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import { requireProjectSession } from "@/server/auth/staff-session";
import { downloadHref } from "@/server/invoicing/downloads";
import { getInvoiceDetail } from "@/server/invoicing/invoice-detail";

import { CreditNoteDialog } from "./credit-note-form";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Detalle de la factura" };

const DOWNLOAD_BASE = "/admin/pagos/facturas/descargar";

/** PDF y ZIP (AttachedDocument + PDF) de un documento aceptado. Rutas con permisos y auditoría. */
function Downloads({ kind, id, label }: { kind: "invoice" | "credit_note"; id: string; label: string }) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button asChild variant="outline" size="sm">
        <a href={downloadHref(DOWNLOAD_BASE, kind, id, "pdf")} download aria-label={`Descargar el PDF de ${label}`}>
          <FileDown /> PDF
        </a>
      </Button>
      <Button asChild variant="outline" size="sm">
        <a href={downloadHref(DOWNLOAD_BASE, kind, id, "zip")} download aria-label={`Descargar el ZIP de ${label}`}>
          <FileArchive /> ZIP
        </a>
      </Button>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-semibold break-all">{children}</dd>
    </>
  );
}

export default async function InvoiceDetailPage({ params }: PageProps<"/admin/pagos/facturas/[id]">) {
  const session = await requireProjectSession();
  const { id } = await params;
  const invoice = await getInvoiceDetail(getDb(), session, id);
  if (!invoice) notFound();
  const label = `${invoice.prefix}${invoice.number}`;
  const status = DIAN_STATUS_LABELS[invoice.dianStatus];

  return (
    <>
      <PageHeader
        title={`Factura ${label}`}
        description={`Manzana ${invoice.blockNumber} · Lote ${invoice.lotNumber} · ${invoice.residentName}`}
        actions={
          <>
            <Button asChild variant="outline">
              <Link href={invoice.paymentId ? `/admin/pagos/${invoice.paymentId}` : `/admin/lotes/${invoice.lotId}`}>
                <ArrowLeft /> {invoice.paymentId ? "Volver al pago" : "Volver al lote"}
              </Link>
            </Button>
            {invoice.creditNoteBlocked === null ? (
              <CreditNoteDialog
                projectId={session.projectId}
                invoiceId={invoice.id}
                invoiceLabel={label}
                lines={invoice.lines.map((l) => ({
                  id: l.id,
                  lineNumber: l.lineNumber,
                  description: l.description,
                  total: l.total,
                  maxCreditable: l.maxCreditable,
                }))}
              />
            ) : null}
          </>
        }
      />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card className="self-start">
          <CardHeader>
            <CardTitle>Resumen</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <Row label="Estado">
                <Badge variant={status.variant}>{status.label}</Badge>
              </Row>
              <Row label="Origen">
                {invoice.paymentReference ? `Pago ${invoice.paymentReference}` : "Aplicación de saldo a favor (rebaja)"}
              </Row>
              <Row label="Emisión">{invoice.issueDate ? formatDay(invoice.issueDate) : "Al firmarla"}</Row>
              <Row label="Base">{formatCOP(invoice.subtotal)}</Row>
              <Row label="IVA">{formatCOP(invoice.vat)}</Row>
              <Row label="Total">{formatCOP(invoice.total)}</Row>
              {invoice.cufe ? <Row label="CUFE">{invoice.cufe}</Row> : null}
            </dl>
            {invoice.dianStatus === "accepted" ? (
              <div className="mt-4">
                <Downloads kind="invoice" id={invoice.id} label={`la factura ${label}`} />
              </div>
            ) : null}
            {invoice.creditNoteBlocked !== null ? (
              <p className="mt-4 text-xs text-muted-foreground">{invoice.creditNoteBlocked}</p>
            ) : null}
          </CardContent>
        </Card>

        <Card className="self-start">
          <CardHeader>
            <CardTitle>Notas crédito</CardTitle>
          </CardHeader>
          <CardContent>
            {invoice.creditNotes.length === 0 && invoice.pendingRequests.length === 0 ? (
              <p className="text-sm text-muted-foreground">Sin notas crédito.</p>
            ) : (
              <ul className="space-y-3 text-sm" aria-label="Notas crédito">
                {invoice.creditNotes.map((note) => (
                  <li key={note.id} className="rounded-xl bg-muted/70 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-semibold">
                        {note.prefix}
                        {note.number} · {formatCOP(note.total)}
                      </p>
                      <Badge variant={DIAN_STATUS_LABELS[note.dianStatus].variant}>{DIAN_STATUS_LABELS[note.dianStatus].label}</Badge>
                    </div>
                    <p className="text-muted-foreground">{CREDIT_NOTE_ORIGIN_LABELS[note.origin]}</p>
                    <p className="text-muted-foreground">{note.note}</p>
                    <p className="text-xs text-muted-foreground">
                      {note.issueDate ? `Emitida el ${formatDay(note.issueDate)}` : `Creada ${formatDateTime(note.createdAt)}`}
                    </p>
                    {note.dianStatus === "accepted" ? (
                      <div className="mt-2">
                        <Downloads kind="credit_note" id={note.id} label={`la nota crédito ${note.prefix}${note.number}`} />
                      </div>
                    ) : null}
                  </li>
                ))}
                {invoice.pendingRequests.map((request) => (
                  <li key={request.id} className="rounded-xl border border-dashed p-3">
                    <p className="font-semibold">{CREDIT_NOTE_ORIGIN_LABELS[request.origin]} · en curso</p>
                    <p className="text-muted-foreground">{request.lastError ?? "La nota se está generando."}</p>
                    <p className="text-xs text-muted-foreground">Solicitada {formatDateTime(request.createdAt)}</p>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Líneas</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-sm" aria-label="Líneas de la factura">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="py-2 pr-3 font-medium">#</th>
                  <th className="py-2 pr-3 font-medium">Concepto</th>
                  <th className="py-2 pr-3 text-right font-medium">Total</th>
                  <th className="py-2 pr-3 text-right font-medium">Acreditado</th>
                  <th className="py-2 text-right font-medium">Máximo acreditable</th>
                </tr>
              </thead>
              <tbody>
                {invoice.lines.map((line) => (
                  <tr key={line.id} className="border-t">
                    <td className="py-2 pr-3 tabular-nums">{line.lineNumber}</td>
                    <td className="py-2 pr-3">{line.description}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{formatCOP(line.total)}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {formatCOP(line.credited.total + line.reserved)}
                    </td>
                    <td className="py-2 text-right tabular-nums">
                      {line.concept === "advance_payment" ? "Con su devolución" : formatCOP(line.maxCreditable)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
