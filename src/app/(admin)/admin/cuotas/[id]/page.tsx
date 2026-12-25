import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FEE_KIND_LABELS } from "@/config/fees";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatDateTime, formatPeriodDay } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import { getFeeDetail } from "@/server/adjustments";
import { requireProjectSession } from "@/server/auth/staff-session";

import { AdjustmentForm } from "./adjustment-form";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Detalle del cargo" };

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-semibold">{children}</dd>
    </>
  );
}

const signed = (amount: number) => (amount > 0 ? `+${formatCOP(amount)}` : formatCOP(amount));

export default async function FeeDetailPage({ params }: PageProps<"/admin/cuotas/[id]">) {
  const session = await requireProjectSession();
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) notFound();
  const fee = await getFeeDetail(getDb(), session, id.data);
  if (!fee) notFound();

  return (
    <>
      <PageHeader
        title={`${fee.kind === "fine" ? "Multa" : "Cuota"} de ${formatPeriodDay(fee.period)}`}
        description={`Manzana ${fee.blockNumber} · Lote ${fee.lotNumber} · ${FEE_KIND_LABELS[fee.kind]}`}
        actions={
          <>
            <Button asChild variant="outline">
              <Link href="/admin/cuotas">
                <ArrowLeft /> Volver a cuotas
              </Link>
            </Button>
            {hasRole(session.role, WRITE_ROLES) ? (
              <AdjustmentForm projectId={session.projectId} feeId={fee.id} lotId={fee.lotId} />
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
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3 text-sm" data-testid="fee-summary">
              <Row label="Valor generado">{formatCOP(fee.originalAmount)}</Row>
              <Row label="Ajustes">{signed(fee.capital - fee.originalAmount)}</Row>
              <Row label="Valor de la cuota">{formatCOP(fee.capital)}</Row>
              <Row label="Pagado de capital">{formatCOP(fee.paidCapital)}</Row>
              <Row label="Pagado de mora">{formatCOP(fee.paidInterest)}</Row>
              {fee.owed ? (
                <>
                  <Row label="Debe de capital hoy">{formatCOP(fee.owed.capital)}</Row>
                  <Row label="Debe de mora hoy">{formatCOP(fee.owed.interest)}</Row>
                </>
              ) : (
                <Row label="Saldo hoy">
                  <span className="font-normal text-muted-foreground">Falta un parámetro de mora (IBC o tasa).</span>
                </Row>
              )}
              {fee.reason ? <Row label="Motivo">{fee.reason}</Row> : null}
              {fee.note ? (
                <Row label="Nota">
                  <span className="block break-words whitespace-pre-line" data-testid="fee-note">
                    {fee.note}
                  </span>
                </Row>
              ) : null}
              <Row label={fee.kind === "fine" ? "Acta o decisión" : "Acta"}>
                {fee.assemblyReference ?? <span className="font-normal text-muted-foreground">Sin acta</span>}
              </Row>
              <Row label="Generada">{formatDateTime(fee.createdAt)}</Row>
            </dl>
          </CardContent>
        </Card>
        <Card className="self-start">
          <CardHeader>
            <CardTitle>Historial de ajustes</CardTitle>
          </CardHeader>
          <CardContent>
            {fee.adjustments.length === 0 ? (
              <p className="text-sm text-muted-foreground">Esta cuota no tiene ajustes.</p>
            ) : (
              <ol className="divide-y text-sm" aria-label="Historial de ajustes">
                {fee.adjustments.map((a) => (
                  <li key={a.id} className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                    <div className="min-w-0">
                      <p className="break-words">{a.reason}</p>
                      <p className="text-xs text-muted-foreground">{formatDateTime(a.createdAt)}</p>
                    </div>
                    <div className="shrink-0 text-right">
                      <Badge variant={a.amount > 0 ? "rose" : "mint"}>{signed(a.amount)}</Badge>
                      <p className="mt-1 text-xs text-muted-foreground">Queda en {formatCOP(a.capitalAfter)}</p>
                      {a.credit > 0 ? (
                        <p className="mt-1 text-xs font-semibold text-mint-ink" data-testid="adjustment-credit">
                          Saldo a favor por ajuste: {formatCOP(a.credit)} (capital {formatCOP(a.creditCapital)}, mora{" "}
                          {formatCOP(a.credit - a.creditCapital)})
                        </p>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
