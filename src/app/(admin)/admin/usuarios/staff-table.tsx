"use client";

import { useMemo } from "react";

import { serverColumns, ServerTable } from "@/components/admin/server-table";
import { Badge } from "@/components/ui/badge";
import { type LoginRole, STAFF_ROLE_LABELS } from "@/config/roles";
import type { StaffRow, StaffStatus } from "@/server/staff";

import { EditStaffForm, SendResetLinkButton, type ProjectChoice } from "./staff-forms";

const helper = serverColumns<StaffRow>();

const STATUS_LABELS: Record<StaffStatus, string> = {
  active: "Activo",
  invited: "Invitado",
  disabled: "Desactivado",
};
const STATUS_VARIANTS = { active: "mint", invited: "sky", disabled: "outline" } as const;

/** Proyectos del usuario; el superadmin entra a todos. */
function projectsLabel(user: StaffRow): string {
  if (user.role === "superadmin") return "Todos";
  if (user.projects.length === 0) return "Ninguno";
  return user.projects.map((p) => (p.active ? p.name : `${p.name} (inactivo)`)).join(", ");
}

function StatusBadge({ status }: { status: StaffStatus }) {
  return <Badge variant={STATUS_VARIANTS[status]}>{STATUS_LABELS[status]}</Badge>;
}

export function StaffTable({
  users,
  projectId,
  currentUserId,
  activeProjects,
  roles,
}: {
  users: StaffRow[];
  projectId: string;
  currentUserId: string;
  activeProjects: ProjectChoice[];
  /** Roles que se pueden asignar hoy (`assignableRoles`). */
  roles: readonly LoginRole[];
}) {
  const columns = useMemo(() => {
    const actions = (user: StaffRow) =>
      user.id === currentUserId ? null : (
        <div className="flex items-center justify-end gap-1">
          <SendResetLinkButton projectId={projectId} user={user} />
          <EditStaffForm projectId={projectId} user={user} activeProjects={activeProjects} roles={roles} />
        </div>
      );
    return helper.columns([
      helper.accessor("name", {
        header: "Nombre",
        cell: (i) => (
          <span className="font-semibold">
            {i.getValue()}
            {i.row.original.id === currentUserId ? (
              <span className="font-normal text-muted-foreground"> (tú)</span>
            ) : null}
          </span>
        ),
      }),
      helper.accessor("email", { header: "Correo" }),
      helper.accessor("role", { header: "Rol", cell: (i) => STAFF_ROLE_LABELS[i.getValue()] }),
      helper.display({ id: "projects", header: "Proyectos", cell: (i) => projectsLabel(i.row.original) }),
      helper.accessor("status", { header: "Estado", cell: (i) => <StatusBadge status={i.getValue()} /> }),
      helper.display({
        id: "actions",
        header: () => <span className="sr-only">Acciones</span>,
        cell: (i) => actions(i.row.original),
      }),
    ]);
  }, [currentUserId, projectId, activeProjects, roles]);

  return (
    <ServerTable
      columns={columns}
      rows={users}
      total={users.length}
      page={1}
      onPageChange={() => {}}
      pending={false}
      emptyMessage="Aún no hay usuarios."
      renderCard={(user) => (
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold">{user.name}</p>
            <p className="truncate text-sm text-muted-foreground">{user.email}</p>
            <p className="truncate text-sm text-muted-foreground">Proyectos: {projectsLabel(user)}</p>
            <div className="mt-1 flex gap-2">
              <Badge variant="outline">{STAFF_ROLE_LABELS[user.role]}</Badge>
              <StatusBadge status={user.status} />
            </div>
          </div>
          {user.id === currentUserId ? null : (
            <div className="flex items-center gap-1">
              <SendResetLinkButton projectId={projectId} user={user} />
              <EditStaffForm projectId={projectId} user={user} activeProjects={activeProjects} roles={roles} />
            </div>
          )}
        </div>
      )}
    />
  );
}
