import Link from "next/link";

import { PageHeader } from "@/components/layout/page-header";
import { PqrStatusBadge } from "@/components/pqr/pqr-ui";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PQR_TYPE_LABELS, pqrLabel } from "@/config/pqr";
import { getDb } from "@/db/client";
import { formatDay } from "@/lib/dates";
import { requireResidentSession } from "@/server/auth/resident-session";
import { listResidentPqrs, RESIDENT_LIST_LIMIT } from "@/server/pqr";
import { requireSection } from "@/server/sections";

import { CreatePqrForm } from "./pqr-forms";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "PQR" };

export default async function PortalPqrPage() {
  requireSection("portal", "pqr");
  const session = await requireResidentSession();
  // Proyecto, lote y residente salen de la sesión.
  const pqrs = await listResidentPqrs(getDb(), session);

  return (
    <>
      <PageHeader title="PQR" description={`Peticiones, quejas y reclamos · ${session.lotLabel}`} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Mis PQR</CardTitle>
          </CardHeader>
          <CardContent>
            {pqrs.length === 0 ? (
              <p className="text-sm text-muted-foreground">Aún no has enviado ninguna PQR.</p>
            ) : (
              <ul className="divide-y" aria-label="Mis PQR">
                {pqrs.map((p) => (
                  <li key={p.id}>
                    <Link
                      href={`/portal/pqr/${p.id}`}
                      className="flex items-start justify-between gap-3 py-3 underline-offset-4 hover:underline"
                      data-testid="portal-pqr-row"
                    >
                      <span className="min-w-0">
                        <span className="block font-medium">
                          {pqrLabel(p.number)} · {PQR_TYPE_LABELS[p.type]}
                        </span>
                        <span className="block truncate text-sm">{p.subject}</span>
                        <span className="block text-xs text-muted-foreground">Fecha límite de respuesta: {formatDay(p.dueOn)}</span>
                      </span>
                      <PqrStatusBadge status={p.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {pqrs.length >= RESIDENT_LIST_LIMIT ? (
              <p className="mt-2 text-xs text-muted-foreground">Se muestran las {RESIDENT_LIST_LIMIT} más recientes.</p>
            ) : null}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Nueva PQR</CardTitle>
          </CardHeader>
          <CardContent>
            <CreatePqrForm />
          </CardContent>
        </Card>
      </div>
    </>
  );
}
