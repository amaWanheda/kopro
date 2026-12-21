import { redirect } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { getDb } from "@/db/client";
import { requireStaffSession } from "@/server/auth/staff-session";
import { listAllProjects } from "@/server/projects";

import { CreateProjectForm, EditProjectForm } from "./project-forms";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Proyectos" };

export default async function ProjectsPage() {
  const session = await requireStaffSession();
  if (session.role !== "superadmin") redirect("/admin");
  const projects = await listAllProjects(getDb(), session);

  return (
    <>
      <PageHeader
        title="Proyectos"
        description={
          session.projectId
            ? "Cambia el proyecto activo con el selector de arriba."
            : "Elige arriba el proyecto en el que vas a trabajar, o crea uno."
        }
        actions={<CreateProjectForm />}
      />
      {projects.length === 0 ? (
        <p className="rounded-2xl border bg-card p-10 text-center text-sm text-muted-foreground">
          Aún no hay proyectos.
        </p>
      ) : (
        <ul className="divide-y rounded-2xl border bg-card">
          {projects.map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-4 py-3 md:px-5">
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{p.name}</p>
                <p className="text-sm text-muted-foreground">NIT {p.nit}</p>
              </div>
              <Badge variant={p.status === "active" ? "mint" : "outline"}>
                {p.status === "active" ? "Activo" : "Inactivo"}
              </Badge>
              <EditProjectForm project={p} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
