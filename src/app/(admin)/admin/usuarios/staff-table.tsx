"use client";

import { useMemo } from "react";

import { serverColumns, ServerTable } from "@/components/admin/server-table";
import { Badge } from "@/components/ui/badge";
import { STAFF_ROLE_LABELS } from "@/config/roles";
import type { StaffRow, StaffStatus } from "@/server/staff";

import { EditStaffForm, SendResetLinkButton } from "./staff-forms";

const helper = serverColumns<StaffRow>();

const STATUS_LABELS: Record<StaffStatus, string> = {
  active: "Activo",
  invited: "Invitado",
  disabled: "Desactivado",
};
const STATUS_VARIANTS = { active: "mint", invited: "sky", disabled: "outline" } as const;

function StatusBadge({ status }: { status: StaffStatus }) {
  return <Badge variant={STATUS_VARIANTS[status]}>{STATUS_LABELS[status]}</Badge>;
}

export function StaffTable({
  users,
  projectId,
  currentUserId,
}: {
  users: StaffRow[];
  projectId: string;
  currentUserId: string;
}) {
  const columns = useMemo(() => {
    const actions = (user: StaffRow) =>
      user.id === currentUserId ? null : (
        <div className="flex items-center justify-end gap-1">
          <SendResetLinkButton projectId={projectId} user={user} />
          <EditStaffForm projectId={projectId} user={user} />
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
      helper.accessor("status", { header: "Estado", cell: (i) => <StatusBadge status={i.getValue()} /> }),
      helper.display({
        id: "actions",
        header: () => <span className="sr-only">Acciones</span>,
        cell: (i) => actions(i.row.original),
      }),
    ]);
  }, [currentUserId, projectId]);

  return (
    <ServerTable
      columns={columns}
      rows={users}
      total={users.length}
      page={1}
      onPageChange={() => {}}
      pending={false}
      emptyMessage="Este proyecto aún no tiene usuarios."
      renderCard={(user) => (
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold">{user.name}</p>
            <p className="truncate text-sm text-muted-foreground">{user.email}</p>
            <div className="mt-1 flex gap-2">
              <Badge variant="outline">{STAFF_ROLE_LABELS[user.role]}</Badge>
              <StatusBadge status={user.status} />
            </div>
          </div>
          {user.id === currentUserId ? null : (
            <div className="flex items-center gap-1">
              <SendResetLinkButton projectId={projectId} user={user} />
              <EditStaffForm projectId={projectId} user={user} />
            </div>
          )}
        </div>
      )}
    />
  );
}
