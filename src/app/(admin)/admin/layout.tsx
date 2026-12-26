import Link from "next/link";
import { Building2, CircleUser, LogOut } from "lucide-react";

import { staffSignOutAction } from "@/app/(admin)/(login)/admin/ingresar/actions";
import { AppShell } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { LOGIN_ROLES, STAFF_ROLE_LABELS } from "@/config/roles";
import { getDb } from "@/db/client";
import { requireStaffSession } from "@/server/auth/staff-session";
import { countOpenIbcAlerts } from "@/server/ibc-notices";
import { countOpenPaymentAlerts } from "@/server/payments/alerts";
import { listSwitchableProjects } from "@/server/projects";
import { localPreviewSlugs } from "@/server/sections";

import { ProjectSwitcher } from "./project-switcher";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  // Todos los roles que ingresan; cada página vuelve a comprobar el suyo.
  const session = await requireStaffSession(LOGIN_ROLES);
  const isSuperadmin = session.role === "superadmin";
  // El portero solo ve Portería: ni alertas, ni contadores, ni datos de otras secciones.
  const isPortero = session.role === "portero";
  const db = getDb();
  const projectId = session.projectId;
  const [projects, openAlerts] = await Promise.all([
    listSwitchableProjects(db, session),
    isPortero
      ? 0
      : // Alertas de pagos del proyecto más los avisos del IBC (nacionales) y el IBC faltante del mes.
        Promise.all([projectId ? countOpenPaymentAlerts(db, { ...session, projectId }) : 0, countOpenIbcAlerts(db)]).then(
          ([payments, ibc]) => payments + ibc,
        ),
  ]);
  // El superadmin siempre ve el selector; los demás, solo si tienen varios proyectos.
  const showSwitcher = isSuperadmin || projects.length > 1;

  return (
    <AppShell
      section="admin"
      showProjects={isSuperadmin}
      badges={isPortero ? {} : { "/admin/alertas": openAlerts }}
      only={isPortero ? ["porteria"] : undefined}
      localPreview={localPreviewSlugs("admin")}
      header={
        <>
          {showSwitcher ? (
            <ProjectSwitcher projects={projects} activeId={session.projectId} />
          ) : (
            <div className="flex min-w-0 items-center gap-2 rounded-full border bg-card px-3 py-1.5 text-sm" title={session.projectName}>
              <Building2 className="size-4 shrink-0 text-primary" />
              <span className="truncate font-medium">{session.projectName}</span>
            </div>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-2 sm:gap-3">
            {/* En el celular el rol se ve en Mi cuenta: el espacio es para el proyecto. */}
            <div className="hidden text-right text-sm leading-tight sm:block">
              <p className="font-semibold">{session.userName}</p>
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
