import { AlertTriangle } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { formatPeriodDay, todayInBogota } from "@/lib/dates";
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

import {
  BillingSettingsForm,
  CorrectionForm,
  FeeDaysCorrectionForm,
  IbcRateForm,
  RateAboveCapNotice,
} from "./mora-forms";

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

  return (
    <>
      <PageHeader
        title="Mora"
        description="Tasa de mora del proyecto e IBC certificado de cada mes. La mora de cada mes usa la menor entre la tasa del proyecto y 1,5 × IBC."
      />

      {settings?.legalCap?.rateAboveCap ? (
        <div className="mb-6">
          <RateAboveCapNotice capPct={settings.legalCap.capPct} />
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
                <dt className="text-muted-foreground">Tasa de mora</dt>
                <dd className="text-right font-semibold" data-testid="late-rate">
                  {settings.lateInterestRatePct === null ? (
                    <Badge variant="rose">Sin registrar</Badge>
                  ) : (
                    `${pct(settings.lateInterestRatePct)} EA`
                  )}
                </dd>
                <dt className="text-muted-foreground">Tope legal este mes</dt>
                <dd className="text-right font-semibold" data-testid="legal-cap-summary">
                  {settings.legalCap === null ? (
                    <Badge variant="butter">Falta el IBC</Badge>
                  ) : (
                    pct(settings.legalCap.capPct)
                  )}
                </dd>
                {settings.lateRateUsedUntil !== null ? (
                  <dd className="col-span-2 flex flex-col items-end gap-2" data-testid="late-rate-locked">
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      {IN_USE}
                      {canEdit && projectId ? (
                        <CorrectionForm
                          target={{ kind: "late_rate", projectId }}
                          earliest={earliestCorrectionDay(today, settings.lateRateUsedUntil)}
                          label="la tasa de mora"
                        />
                      ) : null}
                    </div>
                    <Corrections items={settings.lateRateCorrections} testId="late-rate-corrections" />
                  </dd>
                ) : null}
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

        <Card className="self-start">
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
                    <th className="pb-2 text-right font-medium">Tope (1,5 × IBC)</th>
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
                                  target={{ kind: "ibc", month: m.month }}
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
                        <td className="py-2.5 text-right align-top text-muted-foreground">
                          {m.capPct === null ? "—" : pct(m.capPct)}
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
