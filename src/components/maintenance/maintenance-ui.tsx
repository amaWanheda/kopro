import { Badge } from "@/components/ui/badge";
import {
  MAINTENANCE_ORIGIN_LABELS,
  MAINTENANCE_OVERDUE_LABEL,
  MAINTENANCE_PLAN_STATUS_LABELS,
  MAINTENANCE_PRIORITY_LABELS,
  MAINTENANCE_STATUS_LABELS,
  type MaintenanceOrigin,
  type MaintenancePlanStatus,
  type MaintenancePriority,
  type MaintenanceStatus,
} from "@/config/maintenance";

const STATUS_VARIANT = {
  pending: "sky",
  in_progress: "butter",
  done: "mint",
  cancelled: "secondary",
} as const satisfies Record<MaintenanceStatus, string>;

export function MaintenanceStatusBadge({ status }: { status: MaintenanceStatus }) {
  return <Badge variant={STATUS_VARIANT[status]}>{MAINTENANCE_STATUS_LABELS[status]}</Badge>;
}

const PRIORITY_VARIANT = { low: "outline", medium: "lavender", high: "peach" } as const satisfies Record<MaintenancePriority, string>;

export function MaintenancePriorityBadge({ priority }: { priority: MaintenancePriority }) {
  return <Badge variant={PRIORITY_VARIANT[priority]}>Prioridad {MAINTENANCE_PRIORITY_LABELS[priority].toLowerCase()}</Badge>;
}

export function MaintenanceOverdueBadge() {
  return <Badge variant="rose">{MAINTENANCE_OVERDUE_LABEL}</Badge>;
}

export function MaintenanceOriginBadge({ origin }: { origin: MaintenanceOrigin }) {
  return <Badge variant="outline">{MAINTENANCE_ORIGIN_LABELS[origin]}</Badge>;
}

const PLAN_VARIANT = { active: "mint", paused: "butter", archived: "secondary" } as const satisfies Record<MaintenancePlanStatus, string>;

export function MaintenancePlanStatusBadge({ status }: { status: MaintenancePlanStatus }) {
  return <Badge variant={PLAN_VARIANT[status]}>{MAINTENANCE_PLAN_STATUS_LABELS[status]}</Badge>;
}
