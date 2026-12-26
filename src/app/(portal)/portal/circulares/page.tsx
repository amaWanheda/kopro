import Link from "next/link";
import { Star } from "lucide-react";

import { ImportantBadge, UnreadBadge } from "@/components/circulars/circular-ui";
import { PageHeader } from "@/components/layout/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { CIRCULAR_PORTAL_AUTHOR, circularLabel } from "@/config/circulars";
import { getDb } from "@/db/client";
import { formatDate } from "@/lib/dates";
import { cn } from "@/lib/utils";
import { requireResidentSession } from "@/server/auth/resident-session";
import { listResidentCirculars, RESIDENT_CIRCULAR_LIMIT } from "@/server/circulars";
import { requireSection } from "@/server/sections";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Circulares" };

export default async function PortalCircularsPage() {
  requireSection("portal", "circulares");
  const session = await requireResidentSession();
  // Proyecto, lote y residente salen de la sesión. Abrir la lista no cuenta como leer.
  const items = await listResidentCirculars(getDb(), session);
  const unread = items.filter((c) => !c.read).length;

  return (
    <>
      <PageHeader title="Circulares" description={`Comunicados de la administración · ${session.lotLabel}`} />
      <Card>
        <CardContent>
          {items.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aún no hay circulares.</p>
          ) : (
            <>
              <p className="mb-2 text-sm" data-testid="portal-circulars-unread">
                {unread === 0 ? "Ya leíste todas las circulares." : unread === 1 ? "Tienes 1 circular sin leer." : `Tienes ${unread} circulares sin leer.`}
              </p>
              <ul className="flex flex-col gap-2" aria-label="Circulares">
                {items.map((c) => (
                  <li key={c.id}>
                    <Link
                      href={`/portal/circulares/${c.id}`}
                      className={cn(
                        "flex items-start justify-between gap-3 rounded-xl border p-3 underline-offset-4 hover:underline",
                        c.important && "border-l-4 border-l-rose-ink",
                        !c.read && "bg-sky/30",
                      )}
                      data-testid="portal-circular-row"
                    >
                      <span className="min-w-0">
                        <span className="flex items-center gap-1 text-xs text-muted-foreground">
                          {c.important ? <Star className="size-3 fill-current text-rose-ink" aria-hidden /> : null}
                          {circularLabel(c.number)} · {formatDate(c.publishedAt)} · {CIRCULAR_PORTAL_AUTHOR}
                        </span>
                        <span className={cn("block break-words", c.read ? "font-medium" : "font-extrabold")}>{c.title}</span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end gap-1">
                        {c.important ? <ImportantBadge /> : null}
                        {c.read ? null : <UnreadBadge />}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
          {items.length >= RESIDENT_CIRCULAR_LIMIT ? (
            <p className="mt-2 text-xs text-muted-foreground">Se muestran las {RESIDENT_CIRCULAR_LIMIT} más recientes.</p>
          ) : null}
        </CardContent>
      </Card>
    </>
  );
}
