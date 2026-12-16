import { Building2, Sparkles } from "lucide-react";

import { AppShell } from "@/components/layout/app-shell";
import { getSession } from "@/server/session";

export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  const session = await getSession("admin");

  return (
    <AppShell
      section="admin"
      enabledModules={session.enabledModules}
      header={
        <>
          <div className="hidden min-w-0 items-center gap-2 rounded-full border bg-card px-3 py-1.5 text-sm lg:flex">
            <Building2 className="size-4 text-primary" />
            <span className="truncate font-medium">{session.conjuntoName}</span>
          </div>
          <div className="ml-auto flex items-center gap-3">
            <div className="hidden text-right text-sm leading-tight sm:block">
              <p className="font-semibold">{session.userName}</p>
              <p className="text-xs text-muted-foreground">Administradora</p>
            </div>
            <span className="grid size-9 place-items-center rounded-full bg-peach font-serif font-semibold text-peach-ink">
              {session.userName.charAt(0)}
            </span>
          </div>
        </>
      }
      sidebarFooter={
        <div className="mt-4 rounded-2xl bg-gradient-to-br from-lavender to-sky p-4">
          <p className="flex items-center gap-1.5 text-xs font-semibold text-lavender-ink">
            <Sparkles className="size-3.5" /> Plan Opción 1
          </p>
          <p className="mt-1 text-xs text-foreground/70">
            Pagos en línea activos. Activa cartera, reservas y PQR con el plan completo.
          </p>
        </div>
      }
    >
      {children}
    </AppShell>
  );
}
