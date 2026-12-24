import { AlertTriangle } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { formatDateTime, formatPeriodDay } from "@/lib/dates";
import { formatPct } from "@/lib/validation/billing";
import type { IbcNoticeRow } from "@/server/ibc-notices";

import { ReviewAlertButton } from "./review-button";

/** Enlace al registro manual del IBC (tabla del IBC en Mora). */
export const IBC_MANUAL_HREF = "/admin/mora#ibc";

/** Alerta calculada: empezó el mes y aún no hay IBC. Desaparece cuando llega o se registra. */
export function MissingIbcAlert({ month }: { month: string }) {
  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-xl bg-butter px-4 py-3 text-sm text-butter-ink sm:flex-row sm:items-center sm:justify-between"
      data-testid="missing-ibc-alert"
    >
      <p className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
        Falta el IBC de {formatPeriodDay(month).toLowerCase()}: aún no se publica en datos.gov.co. Sin él no se liquida la
        mora del mes y el portal no deja pagar a quien la deba. Se revisa cada día a las 8:00; si lo tienes certificado,
        regístralo a mano.
      </p>
      <Button asChild size="sm" variant="outline" className="shrink-0">
        <Link href={IBC_MANUAL_HREF}>Registrar IBC</Link>
      </Button>
    </div>
  );
}

function detail(n: IbcNoticeRow): string {
  const month = formatPeriodDay(n.month).toLowerCase();
  if (n.kind === "recorded") {
    return `Se registró automáticamente el IBC de ${month}: ${formatPct(n.officialPct)}. Tasa de mora resultante: ${formatPct(n.officialLateRatePct)} efectivo anual (1,5 × IBC). Resolución ${n.resolution} de la Superfinanciera.`;
  }
  return `El IBC oficial de ${month} es ${formatPct(n.officialPct)} (tasa de mora ${formatPct(n.officialLateRatePct)}, resolución ${n.resolution}), pero el registrado es ${formatPct(n.recordedPct ?? "")} (tasa de mora ${formatPct(n.recordedLateRatePct ?? "")}). No se cambió: rige el registrado. Si está mal, corrígelo en Mora.`;
}

/** Avisos del IBC (nacionales): IBC guardado automáticamente o distinto del registrado. */
export function IbcNotices({ notices, canReview }: { notices: readonly IbcNoticeRow[]; canReview: boolean }) {
  if (notices.length === 0) return null;
  return (
    <ul className="flex flex-col gap-3" aria-label="Avisos del IBC">
      {notices.map((n) => (
        <li key={n.id} data-testid={`ibc-notice-${n.kind}-${n.month.slice(0, 7)}`}>
          <Card>
            <CardContent className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={n.kind === "recorded" ? "mint" : "rose"}>
                    {n.kind === "recorded" ? "IBC registrado" : "IBC oficial distinto del registrado"}
                  </Badge>
                  {n.reviewedAt ? <Badge variant="outline">Revisado</Badge> : <Badge variant="butter">Pendiente</Badge>}
                </div>
                <p className="text-sm text-muted-foreground">{detail(n)}</p>
                {n.kind === "mismatch" ? (
                  <Button asChild size="sm" variant="outline" className="mt-1">
                    <Link href={IBC_MANUAL_HREF}>Ver en Mora</Link>
                  </Button>
                ) : null}
                <p className="text-xs text-muted-foreground">{formatDateTime(n.createdAt)}</p>
              </div>
              {canReview && !n.reviewedAt ? <ReviewAlertButton ibcNoticeId={n.id} /> : null}
            </CardContent>
          </Card>
        </li>
      ))}
    </ul>
  );
}
