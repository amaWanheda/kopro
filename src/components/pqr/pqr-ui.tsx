import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { PQR_OVERDUE_LABEL, PQR_STATUS_LABELS, type PqrStatus } from "@/config/pqr";
import { cn } from "@/lib/utils";

/** Estado de una PQR (panel y portal). «Vencida» es aparte y solo en el panel. */
const STATUS_VARIANT = {
  received: "sky",
  in_progress: "butter",
  answered: "mint",
  closed: "secondary",
} as const satisfies Record<PqrStatus, string>;

export function PqrStatusBadge({ status }: { status: PqrStatus }) {
  return <Badge variant={STATUS_VARIANT[status]}>{PQR_STATUS_LABELS[status]}</Badge>;
}

export function PqrOverdueBadge() {
  return <Badge variant="rose">{PQR_OVERDUE_LABEL}</Badge>;
}

/**
 * Texto escrito por una persona: siempre texto plano (React lo escapa; nunca se
 * interpreta HTML), con sus saltos de línea.
 */
export function PlainText({ children, className }: { children: string; className?: string }) {
  return <p className={cn("text-sm break-words whitespace-pre-wrap", className)}>{children}</p>;
}

/** Burbuja de la conversación. `tone`: residente, respuesta o nota interna. */
export function MessageBubble({
  tone,
  header,
  body,
  testId,
}: {
  tone: "resident" | "answer" | "internal";
  header: ReactNode;
  body: string;
  testId?: string;
}) {
  return (
    <li
      data-testid={testId}
      className={cn(
        "rounded-2xl border p-4",
        tone === "resident" && "bg-card",
        tone === "answer" && "border-primary/30 bg-mint/40",
        tone === "internal" && "border-dashed border-butter-ink/40 bg-butter/60",
      )}
    >
      <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">{header}</div>
      <PlainText>{body}</PlainText>
    </li>
  );
}
