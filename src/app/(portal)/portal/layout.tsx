import { Bell, LogOut } from "lucide-react";

import { signOutAction } from "@/app/(auth)/actions";
import { AppShell } from "@/components/layout/app-shell";
import { ServiceWorkerRegistration } from "@/components/pwa/service-worker-registration";
import { Button } from "@/components/ui/button";
import { requireResidentSession } from "@/server/auth/resident-session";
import { localPreviewSlugs } from "@/server/sections";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export default async function PortalLayout({ children }: LayoutProps<"/portal">) {
  const session = await requireResidentSession();

  return (
    <AppShell
      section="portal"
      localPreview={localPreviewSlugs("portal")}
      header={
        <>
          <p className="hidden truncate text-sm text-muted-foreground lg:block">
            {session.projectName}
          </p>
          <div className="ml-auto flex items-center gap-2">
            <Button variant="ghost" size="icon" aria-label="Notificaciones">
              <Bell className="size-5" />
            </Button>
            <span className="grid size-9 place-items-center rounded-full bg-mint font-semibold text-mint-ink">
              {session.userName.charAt(0)}
            </span>
            <form action={signOutAction}>
              <Button type="submit" variant="ghost" size="icon" aria-label="Cerrar sesión">
                <LogOut className="size-5" />
              </Button>
            </form>
          </div>
        </>
      }
    >
      <ServiceWorkerRegistration />
      {children}
    </AppShell>
  );
}
