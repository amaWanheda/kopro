import { AlertTriangle } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatDateTime, formatPeriodDay, todayInBogota } from "@/lib/dates";
import { formatCOP } from "@/lib/money";
import { formatPct } from "@/lib/validation/billing";
import { requireStaffSession } from "@/server/auth/staff-session";
import {
  earliestCorrectionDay,
  earliestFeeDaysPeriod,
  getBillingSettings,
  listIbcMonths,
  type CorrectionRow,
} from "@/server/billing-settings";

import { MissingIbcAlert } from "../alertas/ibc-alerts";
import { BillingSettingsForm, CorrectionForm, FeeDaysCorrectionForm, IbcRateForm } from "./mora-forms";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Mora" };

const pct = formatPct;

function Corrections({ items, testId }: { items: readonly CorrectionRow[]; testId: string }) {
  if (items.length === 0) return null;
  return (
    <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground" data-testid={testId}>
      {items.map((c) => (
        <li key={`${c.effectiveFrom}-${c.ratePct}`}>
          Corrección desde {c.effectiveFrom}: <span className="font-semibold text-foreground">{pct(c.ratePct)}</span> · {c.reason}
        </li>
      ))}
    </ul>
  );
}

const IN_USE = <Badge variant="outline">En uso, no editable</Badge>;

export default async function LateInterestPage() {
  const session = await requireStaffSession();
  const canEdit = hasRole(session.role, WRITE_ROLES);
  const db = getDb();
  const projectId = session.projectId;
  const [settings, months] = await Promise.all([
    projectId ? getBillingSettings(db, { ...session, projectId }) : null,
    listIbcMonths(db),
  ]);
  const today = todayInBogota();
  const missing = months.filter((m) => m.ratePct === null && m.month <= today);
  const currentMonth = `${today.slice(0, 7)}-01`;
  const missingCurrent = missing.some((m) => m.month === currentMonth);

  return (
    <>
      <PageHeader
        title="Mora"
        description="IBC certificado de cada mes y parámetros de cobro. La tasa de mora de cada mes es siempre el máximo legal: 1,5 × IBC del mes, redondeado a dos decimales. El IBC se trae cada día de datos.gov.co."
      />

      {missingCurrent ? (
        <div className="mb-6">
          <MissingIbcAlert month={currentMonth} />
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card className="self-start">
          <CardHeader>
            <CardTitle>Parámetros de cobro</CardTitle>
            {settings && canEdit && projectId ? (
              <CardAction>
                <BillingSettingsForm projectId={projectId} settings={settings} />
              </CardAction>
            ) : null}
          </CardHeader>
          <CardContent>
            {settings ? (
              <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-3 text-sm">
                <dt className="text-muted-foreground">Tasa de mora este mes</dt>
                <dd className="text-right font-semibold" data-testid="late-rate">
                  {settings.currentLateRate === null ? (
                    <Badge variant="butter">Falta el IBC</Badge>
                  ) : (
                    <>
                      {pct(settings.currentLateRate.ratePct)} EA
                      <span className="block text-xs font-normal text-muted-foreground">
                        1,5 × IBC de {pct(settings.currentLateRate.ibcPct)}
                      </span>
                    </>
                  )}
                </dd>
                <dt className="text-muted-foreground">Vencimiento</dt>
                <dd className="text-right font-semibold">Día {settings.feeDueDay} de cada mes</dd>
                <dt className="text-muted-foreground">Sin mora hasta</dt>
                <dd className="text-right font-semibold">Día {settings.feeGraceDay}</dd>
                {settings.feeDaysUsedUntil !== null ? (
                  <dd className="col-span-2 flex flex-col items-end gap-2" data-testid="fee-days-locked">
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      {IN_USE}
                      {canEdit && projectId ? (
                        <FeeDaysCorrectionForm
                          projectId={projectId}
                          earliest={earliestFeeDaysPeriod(today, settings.feeDaysUsedUntil)}
                        />
                      ) : null}
                    </div>
                    {settings.feeDayCorrections.length > 0 ? (
                      <ul className="space-y-0.5 text-xs text-muted-foreground" data-testid="fee-days-corrections">
                        {settings.feeDayCorrections.map((c) => (
                          <li key={`${c.effectiveFrom}-${c.dueDay}-${c.graceDay}`}>
                            Desde las cuotas de {formatPeriodDay(c.effectiveFrom)}: vence el día{" "}
                            <span className="font-semibold text-foreground">{c.dueDay}</span>, sin mora hasta el día{" "}
                            <span className="font-semibold text-foreground">{c.graceDay}</span> · {c.reason}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </dd>
                ) : null}
                <dt className="text-muted-foreground">Abono mínimo en línea</dt>
                <dd className="text-right font-semibold">
                  {settings.minPartialPayment === null ? "Solo pago total" : formatCOP(settings.minPartialPayment)}
                </dd>
                <dt className="text-muted-foreground">Vigencia del pago en Wompi</dt>
                <dd className="text-right font-semibold">{settings.checkoutTtlMinutes} minutos</dd>
                <dt className="text-muted-foreground">Reutilizar si le quedan</dt>
                <dd className="text-right font-semibold">{settings.checkoutReuseMarginMinutes} minutos o más</dd>
              </dl>
            ) : (
              <p className="text-sm text-muted-foreground">Elige arriba un proyecto para ver sus parámetros.</p>
            )}
          </CardContent>
        </Card>

        <Card className="self-start scroll-mt-6" id="ibc">
          <CardHeader>
            <CardTitle>IBC certificado</CardTitle>
            {canEdit ? (
              <CardAction>
                <IbcRateForm defaultMonth={today.slice(0, 7)} />
              </CardAction>
            ) : null}
          </CardHeader>
          <CardContent>
            {missing.length > 0 ? (
              <p className="mb-4 flex items-start gap-2 rounded-xl bg-butter px-3 py-2 text-sm text-butter-ink" role="status">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                Sin el IBC de un mes no se puede liquidar la mora de ese mes, y el portal no deja pagar a quien la deba.
              </p>
            ) : null}
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="pb-2 font-medium">Mes</th>
                    <th className="pb-2 text-right font-medium">IBC</th>
                    <th className="pb-2 text-right font-medium">Tasa de mora (1,5 × IBC)</th>
                    <th className="pb-2 pl-3 text-right font-medium">Origen</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {months.map((m) => {
                    const earliest = m.usedUntil === null ? null : earliestCorrectionDay(today, m.usedUntil);
                    return (
                      <tr key={m.month} data-testid={`ibc-${m.month.slice(0, 7)}`}>
                        <td className="py-2.5 align-top">
                          {formatPeriodDay(m.month)}
                          {m.usedUntil !== null ? (
                            <div className="mt-1 flex flex-wrap items-center gap-2">
                              {IN_USE}
                              {canEdit && earliest !== null && earliest.slice(0, 7) === m.month.slice(0, 7) ? (
                                <CorrectionForm
                                  month={m.month}
                                  earliest={earliest}
                                  label={`el IBC de ${formatPeriodDay(m.month)}`}
                                />
                              ) : null}
                            </div>
                          ) : null}
                          <Corrections items={m.corrections} testId={`ibc-corrections-${m.month.slice(0, 7)}`} />
                        </td>
                        <td className="py-2.5 text-right align-top font-semibold">
                          {m.ratePct === null ? <Badge variant="butter">Falta</Badge> : pct(m.ratePct)}
                        </td>
                        <td className="py-2.5 text-right align-top text-muted-foreground" data-testid="ibc-late-rate">
                          {m.lateRatePct === null ? "—" : pct(m.lateRatePct)}
                        </td>
                        <td className="py-2.5 pl-3 text-right align-top text-xs text-muted-foreground" data-testid="ibc-source">
                          {m.source === null ? (
                            "—"
                          ) : m.source === "automatic" ? (
                            <>
                              Automático
                              <span className="block">
                                Res. {m.resolution}
                                {m.fetchedAt ? ` · ${formatDateTime(m.fetchedAt)}` : ""}
                              </span>
                            </>
                          ) : (
                            "Manual"
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
