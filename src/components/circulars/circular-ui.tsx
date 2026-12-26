import { FileText, Star } from "lucide-react";

import { PlainText } from "@/components/pqr/pqr-ui";
import { Badge } from "@/components/ui/badge";
import {
  CIRCULAR_IMPORTANT_LABEL,
  CIRCULAR_PORTAL_AUTHOR,
  CIRCULAR_STATUS_LABELS,
  CIRCULAR_UNREAD_LABEL,
  type CircularStatus,
} from "@/config/circulars";
import { cn } from "@/lib/utils";

/** Estado de una circular en el panel. */
const STATUS_VARIANT = {
  draft: "butter",
  published: "mint",
  withdrawn: "secondary",
} as const satisfies Record<CircularStatus, string>;

export function CircularStatusBadge({ status }: { status: CircularStatus }) {
  return <Badge variant={STATUS_VARIANT[status]}>{CIRCULAR_STATUS_LABELS[status]}</Badge>;
}

/** «Importante»: con ícono y texto, no solo color. */
export function ImportantBadge() {
  return (
    <Badge variant="rose" data-testid="circular-important">
      <Star className="size-3 fill-current" aria-hidden /> {CIRCULAR_IMPORTANT_LABEL}
    </Badge>
  );
}

/** «Sin leer»: con un punto y texto, no solo color. */
export function UnreadBadge() {
  return (
    <Badge variant="sky" data-testid="circular-unread">
      <span aria-hidden className="size-2 rounded-full bg-current" /> {CIRCULAR_UNREAD_LABEL}
    </Badge>
  );
}

/** Peso legible del PDF («1,2 MB», «320 KB»). */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toLocaleString("es-CO", { maximumFractionDigits: 1 })} MB`;
  return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString("es-CO")} KB`;
}

/**
 * Cuerpo de la circular tal como lo ve el residente: título, firma
 * «Administración» (nunca el nombre de la persona) y el texto plano con sus
 * saltos de línea (React lo escapa: nunca se interpreta HTML). El panel lo usa
 * también para la vista previa.
 */
export function CircularBody({
  label,
  title,
  body,
  important,
  dateText,
  attachment,
  className,
}: {
  label: string;
  title: string;
  body: string;
  important: boolean;
  dateText: string;
  attachment?: { fileName: string; bytes: number; href: string | null } | null;
  className?: string;
}) {
  return (
    <article className={cn("flex flex-col gap-3 rounded-2xl border bg-card p-4 md:p-6", important && "border-rose-ink/40", className)}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-muted-foreground">{label}</span>
        {important ? <ImportantBadge /> : null}
      </div>
      <h2 className="text-xl font-extrabold break-words">{title}</h2>
      <p className="text-xs text-muted-foreground">
        {CIRCULAR_PORTAL_AUTHOR} · {dateText}
      </p>
      <PlainText className="text-base">{body}</PlainText>
      {attachment ? (
        attachment.href ? (
          <a
            href={attachment.href}
            download
            className="flex min-h-12 items-center gap-2 self-start rounded-xl border px-4 py-2 text-sm font-semibold underline-offset-4 hover:underline"
            data-testid="circular-pdf"
          >
            <FileText className="size-4 shrink-0" aria-hidden />
            <span className="break-all">
              Descargar {attachment.fileName} ({formatBytes(attachment.bytes)})
            </span>
          </a>
        ) : (
          <p className="flex items-center gap-2 text-sm">
            <FileText className="size-4 shrink-0" aria-hidden /> <span className="break-all">{attachment.fileName}</span> ({formatBytes(attachment.bytes)})
          </p>
        )
      ) : null}
    </article>
  );
}
