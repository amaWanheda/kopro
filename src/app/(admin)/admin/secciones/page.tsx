import { PageHeader } from "@/components/layout/page-header";
import { SectionGrid } from "@/components/sections/section-grid";
import { ADMIN_SECTIONS } from "@/config/sections";
import { requireStaffSession } from "@/server/auth/staff-session";
import { localPreviewSlugs } from "@/server/sections";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Secciones" };

export default async function AdminSectionsPage() {
  const session = await requireStaffSession();
  const sections = ADMIN_SECTIONS.filter((s) => s.slug !== "inicio" && (!s.superadminOnly || session.role === "superadmin"));
  return (
    <>
      <PageHeader title="Secciones" description="Todo lo que puedes hacer en el panel." />
      <SectionGrid area="admin" sections={sections} localPreview={localPreviewSlugs("admin")} />
    </>
  );
}
