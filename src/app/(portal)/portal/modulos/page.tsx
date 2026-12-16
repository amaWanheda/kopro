import { PageHeader } from "@/components/layout/page-header";
import { ModuleGrid } from "@/components/modules/module-grid";
import { getSession } from "@/server/session";

export const metadata = { title: "Servicios" };

export default async function PortalModulesPage() {
  const session = await getSession("residente");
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
