import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { redirect } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { requireProjectSession } from "@/server/auth/staff-session";

import { ResidentImport } from "./resident-import";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Importar residentes" };

export default async function ImportResidentsPage() {
  const session = await requireProjectSession();
  if (!hasRole(session.role, WRITE_ROLES)) redirect("/admin/residentes");

  return (
    <>
      <PageHeader
        title="Importar residentes"
        description={`Se crearán en ${session.projectName}. Primero verás una vista previa.`}
        actions={
          <Button asChild variant="ghost">
            <Link href="/admin/residentes">
              <ArrowLeft /> Volver
            </Link>
          </Button>
        }
      />
      <ResidentImport projectId={session.projectId} />
    </>
  );
}
