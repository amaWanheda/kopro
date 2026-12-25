import {
  BadgeCheck,
  BellRing,
  Building2,
  CalendarDays,
  ClipboardList,
  CreditCard,
  FileText,
  FileSpreadsheet,
  Hammer,
  Handshake,
  History,
  House,
  LayoutDashboard,
  Map as MapIcon,
  Megaphone,
  MessageSquareText,
  Percent,
  ReceiptText,
  Send,
  ShieldCheck,
  UserCog,
  Users,
  type LucideIcon,
} from "lucide-react";

import type { Area, SectionSlug } from "@/config/sections";

const ICONS: Record<SectionSlug, LucideIcon> = {
  inicio: LayoutDashboard,
  lotes: MapIcon,
  residentes: Users,
  usuarios: UserCog,
  proyectos: Building2,
  pagos: CreditCard,
  pagar: CreditCard,
  facturas: FileSpreadsheet,
  cuotas: ReceiptText,
  mora: Percent,
  alertas: BellRing,
  recordatorios: Send,
  "estado-de-cuenta": FileText,
  "acuerdos-de-pago": Handshake,
  "paz-y-salvo": BadgeCheck,
  reservas: CalendarDays,
  pqr: MessageSquareText,
  circulares: Megaphone,
  porteria: ShieldCheck,
  asambleas: ClipboardList,
  mantenimiento: Hammer,
};

const PORTAL_ICONS: Partial<Record<SectionSlug, LucideIcon>> = { inicio: House, pagos: History };

/** Ícono de una sección; en el portal, Inicio y Mis pagos usan otros. */
export function sectionIcon(area: Area, slug: SectionSlug): LucideIcon {
  return (area === "portal" ? PORTAL_ICONS[slug] : undefined) ?? ICONS[slug];
}

/** El ícono como componente, para usarlo en JSX sin crear componentes durante el render. */
export function SectionIcon({ area, slug, className }: { area: Area; slug: SectionSlug; className?: string }) {
  const Icon = (area === "portal" ? PORTAL_ICONS[slug] : undefined) ?? ICONS[slug];
  return <Icon className={className} />;
}
