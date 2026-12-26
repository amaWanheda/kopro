import { PageHeader } from "@/components/layout/page-header";
import { SectionGrid } from "@/components/sections/section-grid";
import { PORTAL_SECTIONS } from "@/config/sections";
import { requireResidentSession } from "@/server/auth/resident-session";
import { localPreviewSlugs } from "@/server/sections";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export const metadata = { title: "Servicios" };

export default async function PortalSectionsPage() {
  await requireResidentSession();
  return (
    <>
      <PageHeader title="Servicios" description="Todo lo que puedes hacer en tu proyecto." />
      <SectionGrid
        area="portal"
        sections={PORTAL_SECTIONS.filter((s) => s.slug !== "inicio")}
        localPreview={localPreviewSlugs("portal")}
      />
    </>
  );
}
