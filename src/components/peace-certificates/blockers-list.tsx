import { formatDay } from "@/lib/dates";
import { feeLabel } from "@/lib/fee-label";
import { formatCOP } from "@/lib/money";
import type { PeaceBlocker } from "@/server/peace-certificates";

/** Cuotas que impiden el paz y salvo: vencidas hoy o antes con capital o mora pendientes. */
export function BlockersList({ blockers }: { blockers: readonly PeaceBlocker[] }) {
  return (
    <ul className="divide-y" aria-label="Cuotas pendientes" data-testid="peace-blockers">
      {blockers.map((b) => (
        <li key={b.feeId} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2 text-sm">
          <span className="min-w-0">
            <span className="font-medium">{feeLabel(b)}</span>
            <span className="block text-xs text-muted-foreground">Venció el {formatDay(b.dueDate)}</span>
          </span>
          <span className="text-right">
            <span className="font-semibold">{formatCOP(b.capital + b.interest)}</span>
            {b.interest > 0 ? <span className="block text-xs text-muted-foreground">Mora {formatCOP(b.interest)}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}
