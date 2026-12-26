import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { hasRole, WRITE_ROLES } from "@/config/roles";
import { getDb } from "@/db/client";
import { requireProjectSession } from "@/server/auth/staff-session";
import { listProjectBlocks } from "@/server/circulars";
import { requireSection } from "@/server/sections";

import { CircularEditor } from "../circular-forms";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Nueva circular" };

export default async function NewCircularPage() {
  requireSection("admin", "circulares");
  const session = await requireProjectSession();
  // Consejo y contador solo leen: a la lista.
  if (!hasRole(session.role, WRITE_ROLES)) redirect("/admin/circulares");
  const blocks = await listProjectBlocks(getDb(), session);
  return (
    <>
      <PageHeader
        title="Nueva circular"
        description="Se guarda como borrador: solo la ve la administración hasta que la publiques."
        actions={
          <Button asChild variant="outline">
            <Link href="/admin/circulares">
              <ArrowLeft /> Volver
            </Link>
          </Button>
        }
      />
      <Card>
        <CardContent>
          <CircularEditor projectId={session.projectId} blocks={blocks} />
        </CardContent>
      </Card>
    </>
  );
}
