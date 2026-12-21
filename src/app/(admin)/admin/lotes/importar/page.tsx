import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { requireProjectSession } from "@/server/auth/staff-session";

import { LotImport } from "./lot-import";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Importar lotes" };

export default async function ImportLotsPage() {
  const session = await requireProjectSession();
  if (!hasRole(session.role, WRITE_ROLES)) redirect("/admin/lotes");

  return (
    <>
      <PageHeader
        title="Importar lotes"
        description={`Se crearán en ${session.projectName}. Primero verás una vista previa.`}
        actions={
          <Button asChild variant="ghost">
            <Link href="/admin/lotes">
              <ArrowLeft /> Volver
            </Link>
          </Button>
        }
      />
      <LotImport projectId={session.projectId} />
    </>
  );
}
