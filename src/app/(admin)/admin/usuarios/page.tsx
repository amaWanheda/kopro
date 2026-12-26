import { PageHeader } from "@/components/layout/page-header";
import { SUPERADMIN_ONLY } from "@/config/roles";
import { getDb } from "@/db/client";
import { requireProjectSession } from "@/server/auth/staff-session";
import { listAllProjects } from "@/server/projects";
import { assignableRoles, listStaff } from "@/server/staff";

import { InviteStaffForm } from "./staff-forms";
import { StaffTable } from "./staff-table";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Usuarios" };

/** Solo el superadmin gestiona usuarios; cada acción lo vuelve a comprobar en el servidor. */
export default async function StaffPage() {
  const session = await requireProjectSession(SUPERADMIN_ONLY);
  const db = getDb();
  const [users, projects] = await Promise.all([listStaff(db, session), listAllProjects(db, session)]);
  const activeProjects = projects
    .filter((p) => p.status === "active")
    .map((p) => ({ id: p.id, name: p.name, active: true }));
  // El rol portero solo aparece con Portería abierta; el servidor lo vuelve a comprobar.
  const roles = assignableRoles();

  return (
    <>
      <PageHeader
        title="Usuarios"
        description="Quiénes entran al panel y a qué proyectos. Los superadmin entran a todos."
        actions={<InviteStaffForm projectId={session.projectId} activeProjects={activeProjects} roles={roles} />}
      />
      <StaffTable
        users={users}
        projectId={session.projectId}
        currentUserId={session.authUserId}
        activeProjects={activeProjects}
        roles={roles}
      />
    </>
  );
}
