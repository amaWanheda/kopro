import {
  CalendarDays,
  ClipboardList,
  CreditCard,
  Hammer,
  Megaphone,
  MessageSquareText,
  ShieldCheck,
  Wallet,
  type LucideIcon,
} from "lucide-react";

import type { ModuleKey } from "@/config/modules";

export const moduleIcons: Record<ModuleKey, LucideIcon> = {
  payments: CreditCard,
  portfolio: Wallet,
  reservations: CalendarDays,
  pqr: MessageSquareText,
  announcements: Megaphone,
  gatehouse: ShieldCheck,
  assemblies: ClipboardList,
  maintenance: Hammer,
};
