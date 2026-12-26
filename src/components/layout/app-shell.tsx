import type { ReactNode } from "react";

import { BrandLogo } from "@/components/brand/brand-logo";
import type { SectionSlug } from "@/config/sections";

import { BottomNav, SidebarNav, type Section } from "./nav";
import { SiteFooter } from "./site-footer";

type AppShellProps = {
  children: ReactNode;
  section: Section;
  /** Contenido de la barra superior (usuario, proyecto, acciones). */
  header: ReactNode;
  /** Enlace a Proyectos: solo para el superadmin. */
  showProjects?: boolean;
  /** Contadores de la barra lateral por enlace. */
  badges?: Readonly<Record<string, number>>;
  /** Secciones aún bloqueadas que se abren en la vista previa local (`localPreviewSlugs`). */
  localPreview?: readonly SectionSlug[];
  /** Solo estas secciones, sin «Más» (el portero: solo Portería). */
  only?: readonly SectionSlug[];
};

/**
 * Estructura común del panel y del portal:
 * barra lateral en escritorio, barra superior + barra inferior en móvil.
 */
export function AppShell({
  children,
  section,
  header,
  showProjects = false,
  badges,
  localPreview = [],
  only,
}: AppShellProps) {
  const homeHref = `/${section}`;
  return (
    <div className="flex min-h-dvh w-full">
      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col border-r bg-sidebar px-4 py-6 lg:flex print:hidden">
        <BrandLogo variant="compact" href={homeHref} className="mx-auto w-32" />
        <div className="mt-8 flex-1 overflow-y-auto">
          <SidebarNav section={section} showProjects={showProjects} badges={badges} localPreview={localPreview} only={only} />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 border-b bg-background/80 backdrop-blur-lg print:hidden">
          <div className="mx-auto flex h-16 w-full max-w-6xl items-center gap-3 px-4 md:px-8">
            <BrandLogo variant="compact" href={homeHref} className="lg:hidden" />
            <div className="ml-auto flex min-w-0 flex-1 items-center gap-2 lg:ml-0">
              {header}
            </div>
          </div>
        </header>
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 pt-6 pb-10 md:px-8 print:max-w-none print:p-0">
          {children}
        </main>
        {/* En el celular deja libre el espacio de la barra inferior. */}
        <SiteFooter className="pb-[calc(6rem+env(safe-area-inset-bottom))] lg:pb-5 print:hidden" />
      </div>

      <BottomNav section={section} showProjects={showProjects} localPreview={localPreview} only={only} />
    </div>
  );
}
