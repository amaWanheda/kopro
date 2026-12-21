import { PageHeader } from "@/components/layout/page-header";
import { SUPERADMIN_ONLY } from "@/config/roles";
import { getDb } from "@/db/client";
import { requireProjectSession } from "@/server/auth/staff-session";
import { listStaff } from "@/server/staff";

import { InviteStaffForm } from "./staff-forms";
import { StaffTable } from "./staff-table";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Usuarios" };

/** Solo el superadmin gestiona usuarios; cada acción lo vuelve a comprobar en el servidor. */
export default async function StaffPage() {
  const session = await requireProjectSession(SUPERADMIN_ONLY);
  const users = await listStaff(getDb(), session);

  return (
    <>
      <PageHeader
        title="Usuarios"
        description={`Quiénes entran al panel de ${session.projectName}. Los superadmin ven todos los proyectos.`}
        actions={<InviteStaffForm projectId={session.projectId} />}
      />
      <StaffTable users={users} projectId={session.projectId} currentUserId={session.authUserId} />
    </>
  );
}
