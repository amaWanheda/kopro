import Link from "next/link";
import { Building2, CircleUser, LogOut } from "lucide-react";

import { staffSignOutAction } from "@/app/(admin)/(login)/admin/ingresar/actions";
import { AppShell } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { STAFF_ROLE_LABELS } from "@/config/roles";
import { getDb } from "@/db/client";
import { requireStaffSession } from "@/server/auth/staff-session";
import { countOpenPaymentAlerts } from "@/server/payments/alerts";
import { listAllProjects } from "@/server/projects";

import { ProjectSwitcher } from "./project-switcher";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  const session = await requireStaffSession();
  const isSuperadmin = session.role === "superadmin";
  const db = getDb();
  const projectId = session.projectId;
  const [projects, openAlerts] = await Promise.all([
    isSuperadmin ? listAllProjects(db, session) : [],
    projectId ? countOpenPaymentAlerts(db, { ...session, projectId }) : 0,
  ]);

  return (
    <AppShell
      section="admin"
      showProjects={isSuperadmin}
      badges={{ "/admin/alertas": openAlerts }}
      header={
        <>
          {isSuperadmin ? (
            <ProjectSwitcher
              projects={projects.map((p) => ({
                id: p.id,
                name: p.name,
                active: p.status === "active",
              }))}
              activeId={session.projectId}
            />
          ) : (
            <div className="flex min-w-0 items-center gap-2 rounded-full border bg-card px-3 py-1.5 text-sm">
              <Building2 className="size-4 shrink-0 text-primary" />
              <span className="truncate font-medium">{session.projectName}</span>
            </div>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
            <div className="text-right text-sm leading-tight">
              <p className="hidden font-semibold sm:block">{session.userName}</p>
              <p className="text-xs text-muted-foreground">
                {STAFF_ROLE_LABELS[session.role]}
              </p>
            </div>
            <Button asChild variant="ghost" size="icon" aria-label="Mi cuenta">
              <Link href="/admin/cuenta">
                <CircleUser className="size-5" />
              </Link>
            </Button>
            <form action={staffSignOutAction}>
              <Button type="submit" variant="ghost" size="icon" aria-label="Cerrar sesión">
                <LogOut className="size-5" />
              </Button>
            </form>
          </div>
        </>
      }
    >
      {children}
    </AppShell>
  );
}
