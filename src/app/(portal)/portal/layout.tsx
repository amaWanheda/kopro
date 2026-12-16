import { Bell } from "lucide-react";

import { AppShell } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { getSession } from "@/server/session";

export default async function PortalLayout({ children }: LayoutProps<"/portal">) {
  const session = await getSession("residente");

  return (
    <AppShell
      section="portal"
      enabledModules={session.enabledModules}
      header={
        <>
          <p className="hidden truncate text-sm text-muted-foreground lg:block">
            {session.conjuntoName}
          </p>
          <div className="ml-auto flex items-center gap-2">
            <Button variant="ghost" size="icon" aria-label="Notificaciones">
              <Bell className="size-5" />
            </Button>
            <span className="grid size-9 place-items-center rounded-full bg-mint font-serif font-semibold text-mint-ink">
              {session.userName.charAt(0)}
            </span>
          </div>
        </>
      }
    >
      {children}
    </AppShell>
  );
}
