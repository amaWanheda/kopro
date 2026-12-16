import type { ReactNode } from "react";

import { Logo } from "@/components/brand/logo";
import type { ModuleKey } from "@/config/modules";

import { BottomNav, SidebarNav, type Section } from "./nav";

type AppShellProps = {
  children: ReactNode;
  section: Section;
  enabledModules: readonly ModuleKey[];
  /** Contenido de la barra superior (usuario, conjunto, acciones). */
  header: ReactNode;
  sidebarFooter?: ReactNode;
};

/**
 * Estructura común del panel y del portal:
 * barra lateral en escritorio, barra superior + barra inferior en móvil.
 */
export function AppShell({
  children,
  section,
  enabledModules,
  header,
  sidebarFooter,
}: AppShellProps) {
  const homeHref = `/${section}`;
  return (
    <div className="flex min-h-dvh w-full">
      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col border-r bg-sidebar px-4 py-6 lg:flex">
        <Logo href={homeHref} className="px-2" />
        <div className="mt-8 flex-1 overflow-y-auto">
          <SidebarNav section={section} enabled={enabledModules} />
        </div>
        {sidebarFooter}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 border-b bg-background/80 backdrop-blur-lg">
          <div className="mx-auto flex h-16 w-full max-w-6xl items-center gap-3 px-4 md:px-8">
            <Logo href={homeHref} className="lg:hidden [&>span]:text-xl" />
            <div className="ml-auto flex min-w-0 items-center gap-2 lg:ml-0 lg:w-full">
              {header}
            </div>
          </div>
        </header>
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 pt-6 pb-28 md:px-8 lg:pb-12">
          {children}
        </main>
      </div>

      <BottomNav section={section} enabled={enabledModules} />
    </div>
  );
}
