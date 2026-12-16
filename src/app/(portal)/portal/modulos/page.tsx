import { PageHeader } from "@/components/layout/page-header";
import { ModuleGrid } from "@/components/modules/module-grid";
import { requireResidentSession } from "@/server/auth/resident-session";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Servicios" };

export default async function PortalModulesPage() {
  const session = await requireResidentSession();
  return (
    <>
      <PageHeader title="Servicios" description="Todo lo que puedes hacer en tu conjunto." />
      <ModuleGrid
        section="portal"
        modules={["payments", "portfolio", "reservations", "pqr", "announcements"]}
        enabled={session.enabledModules}
      />
    </>
  );
}
