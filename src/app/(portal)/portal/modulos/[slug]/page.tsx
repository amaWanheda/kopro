import { notFound, redirect } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { LockedModule } from "@/components/modules/locked-module";
import { findModuleBySlug, isModuleEnabled, type ModuleKey, MODULES } from "@/config/modules";
import { getSession } from "@/server/session";

const PORTAL_MODULES: ModuleKey[] = ["payments", "portfolio", "reservations", "pqr", "announcements"];

export function generateStaticParams() {
  return PORTAL_MODULES.map((key) => ({ slug: MODULES[key].slug }));
}

export default async function PortalModulePage({ params }: PageProps<"/portal/modulos/[slug]">) {
  const { slug } = await params;
  const mod = findModuleBySlug(slug);
  if (!mod || !PORTAL_MODULES.includes(mod.key)) notFound();

  const session = await getSession("residente");
  if (!isModuleEnabled(session.enabledModules, mod.key)) {
    return <LockedModule module={mod} backHref="/portal/modulos" />;
  }
  if (mod.key === "payments") redirect("/portal/pagar");

  return <PageHeader title={mod.name} description={mod.description} />;
}
