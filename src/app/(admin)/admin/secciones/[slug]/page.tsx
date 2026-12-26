import { notFound, redirect } from "next/navigation";

import { ComingSoon } from "@/components/sections/coming-soon";
import { LOGIN_ROLES, STAFF_ROLES } from "@/config/roles";
import { ADMIN_SECTIONS, findSection } from "@/config/sections";
import { requireStaffSession } from "@/server/auth/staff-session";
import { isSectionOpen } from "@/server/sections";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export function generateStaticParams() {
  return ADMIN_SECTIONS.filter((s) => s.status === "coming_soon").map((s) => ({ slug: s.slug }));
}

export default async function AdminSectionPage({ params }: PageProps<"/admin/secciones/[slug]">) {
  const { slug } = await params;
  const section = findSection("admin", slug);
  if (!section) notFound();
  // El portero solo ve la de Portería («Próximamente» mientras esté bloqueada).
  await requireStaffSession(section.slug === "porteria" ? LOGIN_ROLES : STAFF_ROLES);
  // Abierta (disponible, o con código en la vista previa local): a su ruta real.
  if (isSectionOpen(section.slug)) redirect(section.href);
  return <ComingSoon area="admin" section={section} />;
}
