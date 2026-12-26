"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LayoutGrid, Lock, type LucideIcon } from "lucide-react";

import { sectionIcon } from "@/components/brand/section-icon";
import { type Area, COMING_SOON_LABEL, LOCAL_PREVIEW_LABEL, type SectionSlug, SECTIONS } from "@/config/sections";
import { cn } from "@/lib/utils";

export type Section = Area;

type NavItem = {
  href: string;
  label: string;
  /** Etiqueta de la barra inferior (más corta si hace falta). */
  shortLabel: string;
  icon: LucideIcon;
  /** Sección «coming_soon»: se muestra con candado y sin enlace. */
  locked: boolean;
  /** Bloqueada para el cliente, pero abierta en la vista previa local. */
  preview: boolean;
  /** Coincidencia exacta (para la página de inicio de cada área). */
  exact: boolean;
};

/** Barra inferior del celular: lo más usado y «Más» con todas las secciones. */
const MOBILE: Record<Area, readonly SectionSlug[]> = {
  admin: ["inicio", "lotes", "pagos", "cuotas"],
  portal: ["inicio", "pagar", "pagos"],
};

function buildNav(area: Area, showProjects: boolean, localPreview: readonly SectionSlug[], only?: readonly SectionSlug[]) {
  const items = SECTIONS[area]
    .filter((s) => (only ? only.includes(s.slug) : showProjects || !s.superadminOnly))
    .map((s): NavItem & { slug: SectionSlug } => {
      const preview = s.status === "coming_soon" && localPreview.includes(s.slug);
      return {
        slug: s.slug,
        href: s.href,
        label: s.name,
        shortLabel: s.shortName ?? s.name,
        icon: sectionIcon(area, s.slug),
        locked: s.status === "coming_soon" && !preview,
        preview,
        exact: s.href === `/${area}`,
      };
    });
  const more: NavItem = {
    href: `/${area}/secciones`,
    label: "Más",
    shortLabel: "Más",
    icon: LayoutGrid,
    locked: false,
    preview: false,
    exact: true,
  };
  return {
    sidebar: items,
    // Con `only`, la barra inferior muestra solo esas secciones, sin «Más».
    mobile: only ? items : [...MOBILE[area].flatMap((slug) => items.filter((i) => i.slug === slug)), more],
  };
}

function useIsActive() {
  const pathname = usePathname();
  return (item: NavItem) =>
    item.exact ? pathname === item.href : pathname.startsWith(item.href);
}

type NavProps = {
  section: Section;
  showProjects: boolean;
  /** Contadores por enlace (p. ej. alertas sin revisar). */
  badges?: Readonly<Record<string, number>>;
  /**
   * Secciones bloqueadas para el cliente que se abren en la vista previa local.
   * Las calcula el servidor (`localPreviewSlugs`): este componente no lo decide.
   */
  localPreview?: readonly SectionSlug[];
  /** Solo estas secciones (el portero: Portería). */
  only?: readonly SectionSlug[];
};

/** Navegación lateral para escritorio. */
export function SidebarNav({ section, showProjects, badges = {}, localPreview = [], only }: NavProps) {
  const isActive = useIsActive();
  const items = buildNav(section, showProjects, localPreview, only).sidebar;
  return (
    <ul className="flex flex-col gap-1">
      {items.map((item) => {
        if (item.locked) {
          return (
            <li key={item.href}>
              <div
                aria-disabled="true"
                data-testid="nav-locked"
                className="flex cursor-default items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-muted-foreground/80"
              >
                <item.icon className="size-[18px] opacity-60" />
                <span className="flex-1">
                  {item.label}
                  <span className="block text-[11px] font-normal">{COMING_SOON_LABEL}</span>
                </span>
                <Lock className="size-3.5 opacity-50" aria-label="Bloqueado" />
              </div>
            </li>
          );
        }
        const active = isActive(item);
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-card hover:text-foreground",
                active && "bg-card text-foreground shadow-sm",
              )}
            >
              <item.icon className={cn("size-[18px]", active && "text-primary")} />
              <span className="flex-1">
                {item.label}
                {item.preview ? (
                  <span className="block text-[11px] font-normal" data-testid="nav-local-preview">
                    {LOCAL_PREVIEW_LABEL}
                  </span>
                ) : null}
              </span>
              {badges[item.href] ? (
                <span
                  className="grid min-w-5 place-items-center rounded-full bg-destructive px-1.5 text-[11px] font-semibold text-white"
                  aria-label={`${badges[item.href]} sin revisar`}
                  data-testid="nav-badge"
                >
                  {badges[item.href]}
                </span>
              ) : null}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** Barra inferior estilo app para móvil. */
export function BottomNav({ section, showProjects, localPreview = [], only }: NavProps) {
  const isActive = useIsActive();
  const items = buildNav(section, showProjects, localPreview, only).mobile;
  return (
    <nav
      aria-label="Navegación principal"
      className="fixed inset-x-0 bottom-0 z-40 border-t bg-card/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-lg lg:hidden print:hidden"
    >
      <ul
        className="mx-auto grid max-w-md"
        style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
      >
        {items.map((item) => {
          const active = isActive(item);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 px-1 py-2 text-center text-[11px] leading-tight font-medium text-muted-foreground",
                  active && "text-primary",
                )}
              >
                <span
                  className={cn(
                    "grid h-7 w-12 place-items-center rounded-full transition-colors",
                    active && "bg-lavender",
                  )}
                >
                  <item.icon className="size-[18px]" />
                </span>
                <span data-slot="bottom-nav-label" className="block max-w-full truncate whitespace-nowrap">
                  {item.shortLabel}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
