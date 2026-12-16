import { notFound, redirect } from "next/navigation";

import { LockedModule } from "@/components/modules/locked-module";
import { PageHeader } from "@/components/layout/page-header";
import { findModuleBySlug, isModuleEnabled, MODULE_KEYS, MODULES } from "@/config/modules";
import { getSession } from "@/server/session";

export function generateStaticParams() {
  return MODULE_KEYS.map((key) => ({ slug: MODULES[key].slug }));
}

export default async function AdminModulePage({ params }: PageProps<"/admin/modulos/[slug]">) {
  const { slug } = await params;
  const mod = findModuleBySlug(slug);
  if (!mod) notFound();

  const session = await getSession("admin");
  if (!isModuleEnabled(session.enabledModules, mod.key)) {
    return <LockedModule module={mod} backHref="/admin/modulos" />;
  }
  if (mod.key === "payments") redirect("/admin/pagos");

  // Punto de partida para construir un módulo activo.
  return <PageHeader title={mod.name} description={mod.description} />;
}
