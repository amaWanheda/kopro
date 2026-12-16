import { PageHeader } from "@/components/layout/page-header";
import { ModuleGrid } from "@/components/modules/module-grid";
import { MODULE_KEYS } from "@/config/modules";
import { getSession } from "@/server/session";

export const metadata = { title: "Módulos" };

export default async function AdminModulesPage() {
  const session = await getSession("admin");
  return (
    <>
      <PageHeader
        title="Módulos"
        description="Lo que tu conjunto tiene activo y lo que puedes sumar."
      />
      <ModuleGrid
        section="admin"
        modules={MODULE_KEYS}
        enabled={session.enabledModules}
      />
    </>
  );
}
