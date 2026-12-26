import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { requireProjectSession } from "@/server/auth/staff-session";
import { findPqrForOrder } from "@/server/maintenance";
import { isSectionOpen, requireSection } from "@/server/sections";

import { CreateOrderForm } from "../maintenance-forms";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Nueva orden de trabajo" };

/** Nueva orden correctiva. `?pqr=`: vinculada a esa PQR del proyecto (solo con la sección PQR abierta). */
export default async function NewMaintenanceOrderPage({ searchParams }: PageProps<"/admin/mantenimiento/nueva">) {
  requireSection("admin", "mantenimiento");
  const session = await requireProjectSession();
  // Consejo y contador solo leen: a la lista.
  if (!hasRole(session.role, WRITE_ROLES)) redirect("/admin/mantenimiento");
  const { pqr: pqrParam } = await searchParams;
  let pqr: { id: string; number: number } | null = null;
  if (typeof pqrParam === "string" && pqrParam !== "") {
    if (!isSectionOpen("pqr")) notFound();
    pqr = await findPqrForOrder(getDb(), session, pqrParam);
    if (!pqr) notFound();
  }
  const back = pqr ? `/admin/pqr/${pqr.id}` : "/admin/mantenimiento";
  return (
    <>
      <PageHeader
        title="Nueva orden de trabajo"
        description="Orden correctiva. Las órdenes preventivas las crean los planes."
        actions={
          <Button asChild variant="outline">
            <Link href={back}>
              <ArrowLeft /> Volver
            </Link>
          </Button>
        }
      />
      <Card>
        <CardContent>
          <CreateOrderForm projectId={session.projectId} pqr={pqr} />
        </CardContent>
      </Card>
    </>
  );
}
