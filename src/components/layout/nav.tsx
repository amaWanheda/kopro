"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  CreditCard,
  History,
  House,
  LayoutDashboard,
  LayoutGrid,
  Lock,
  type LucideIcon,
} from "lucide-react";

import { moduleIcons } from "@/components/brand/module-icon";
import { MODULES, type ModuleKey } from "@/config/modules";
import { cn } from "@/lib/utils";

export type Section = "admin" | "portal";

type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  locked?: boolean;
  /** Coincidencia exacta (para la página de inicio de cada sección). */
  exact?: boolean;
};

const ADMIN_MODULES: ModuleKey[] = [
  "portfolio",
  "reservations",
  "pqr",
  "announcements",
  "gatehouse",
  "assemblies",
  "maintenance",
];

const PORTAL_MODULES: ModuleKey[] = ["portfolio", "reservations", "pqr", "announcements"];

function moduleItem(section: Section, key: ModuleKey, enabled: readonly ModuleKey[]): NavItem {
  const m = MODULES[key];
  return {
    href: `/${section}/modulos/${m.slug}`,
    label: m.name,
    icon: moduleIcons[key],
    locked: !enabled.includes(key),
  };
}

function buildNav(section: Section, enabled: readonly ModuleKey[]) {
  if (section === "admin") {
    const home: NavItem = { href: "/admin", label: "Inicio", icon: LayoutDashboard, exact: true };
    const payments: NavItem = { href: "/admin/pagos", label: "Pagos", icon: CreditCard };
    return {
      sidebar: [home, payments, ...ADMIN_MODULES.map((k) => moduleItem(section, k, enabled))],
      mobile: [
        home,
        payments,
        { href: "/admin/modulos", label: "Módulos", icon: LayoutGrid } satisfies NavItem,
      ],
    };
  }
  const home: NavItem = { href: "/portal", label: "Inicio", icon: House, exact: true };
  const pay: NavItem = { href: "/portal/pagar", label: "Pagar", icon: CreditCard };
  const history: NavItem = { href: "/portal/pagos", label: "Mis pagos", icon: History };
  return {
    sidebar: [home, pay, history, ...PORTAL_MODULES.map((k) => moduleItem(section, k, enabled))],
    mobile: [
      home,
      pay,
      history,
      { href: "/portal/modulos", label: "Más", icon: LayoutGrid, exact: true } satisfies NavItem,
    ],
  };
}

function useIsActive() {
  const pathname = usePathname();
  return (item: NavItem) =>
    item.exact ? pathname === item.href : pathname.startsWith(item.href);
}

type NavProps = { section: Section; enabled: readonly ModuleKey[] };

/** Navegación lateral para escritorio. */
export function SidebarNav({ section, enabled }: NavProps) {
  const isActive = useIsActive();
  const items = buildNav(section, enabled).sidebar;
  return (
    <ul className="flex flex-col gap-1">
      {items.map((item) => {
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
              <span className="flex-1">{item.label}</span>
              {item.locked ? <Lock className="size-3.5 opacity-50" aria-label="Bloqueado" /> : null}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** Barra inferior estilo app para móvil. */
export function BottomNav({ section, enabled }: NavProps) {
  const isActive = useIsActive();
  const items = buildNav(section, enabled).mobile;
  return (
    <nav
      aria-label="Navegación principal"
      className="fixed inset-x-0 bottom-0 z-40 border-t bg-card/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-lg lg:hidden"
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
                  "flex flex-col items-center gap-1 py-2.5 text-[11px] font-medium text-muted-foreground",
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
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
