import { notFound, redirect } from "next/navigation";

import { ComingSoon } from "@/components/sections/coming-soon";
import { findSection, PORTAL_SECTIONS } from "@/config/sections";
import { requireResidentSession } from "@/server/auth/resident-session";

// La sesión se lee en cada petición (cookies): no hay shell estático útil.
export const instant = false;

export function generateStaticParams() {
  return PORTAL_SECTIONS.filter((s) => s.status === "coming_soon").map((s) => ({ slug: s.slug }));
}

export default async function PortalSectionPage({ params }: PageProps<"/portal/secciones/[slug]">) {
  const { slug } = await params;
  const section = findSection("portal", slug);
  if (!section) notFound();
  await requireResidentSession();
  if (section.status === "available") redirect(section.href);
  return <ComingSoon area="portal" section={section} />;
}
