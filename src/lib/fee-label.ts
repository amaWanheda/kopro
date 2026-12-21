import { FEE_CONCEPT_LABELS, type FeeKind } from "@/config/fees";
import { formatPeriodDay } from "@/lib/dates";

/** "Cuota ordinaria · octubre de 2026", "Multa · octubre de 2026". */
export function feeLabel(fee: { kind: FeeKind; period: string }): string {
  return `${FEE_CONCEPT_LABELS[fee.kind]} · ${formatPeriodDay(fee.period).toLowerCase()}`;
}
