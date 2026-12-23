"use client";

import { useState, useTransition } from "react";
import { KeyRound, Pencil, UserPlus } from "lucide-react";

import {
  CheckboxListField,
  FormDialog,
  optionsOf,
  SelectField,
  TextField,
} from "@/components/admin/form-dialog";
import { Button } from "@/components/ui/button";
import { STAFF_ROLE_LABELS, STAFF_ROLES, type StaffRole } from "@/config/roles";
import type { StaffRow } from "@/server/staff";

import { inviteStaffAction, sendStaffPasswordResetAction, updateStaffAction } from "./actions";

const roles = optionsOf(STAFF_ROLES, STAFF_ROLE_LABELS);
const ROLE_HINT =
  "Superadministración gestiona todos los proyectos y los usuarios. Consejo solo consulta. Contaduría consulta y exporta.";

/** Proyecto que se puede asignar en los formularios. */
export type ProjectChoice = { id: string; name: string; active: boolean };

const PROJECTS_HINT = "El rol es el mismo en todos sus proyectos.";

/** Rol y proyectos: la lista se oculta con el rol superadmin, que entra a todos. */
function RoleAndProjects({
  projects,
  defaultRole,
  defaultProjectIds = [],
}: {
  projects: ProjectChoice[];
  defaultRole?: StaffRole;
  defaultProjectIds?: string[];
}) {
  const [role, setRole] = useState<string>(defaultRole ?? "");
  return (
    <>
      <SelectField
        label="Rol"
        name="role"
        placeholder={defaultRole ? undefined : "Elige"}
        options={roles}
        defaultValue={defaultRole}
        hint={ROLE_HINT}
        onValueChange={setRole}
      />
      <CheckboxListField
        label="Proyectos"
        name="projectIds"
        options={projects.map((p) => ({ value: p.id, label: p.active ? p.name : `${p.name} (inactivo)` }))}
        defaultValues={defaultProjectIds}
        hint={PROJECTS_HINT}
        hidden={role === "superadmin"}
      />
    </>
  );
}

/** `activeProjects`: los proyectos activos, los únicos que se pueden asignar a alguien nuevo. */
export function InviteStaffForm({ projectId, activeProjects }: { projectId: string; activeProjects: ProjectChoice[] }) {
  return (
    <FormDialog
      trigger={
        <Button>
          <UserPlus /> Invitar usuario
        </Button>
      }
      title="Invitar usuario"
      description="Le llegará un correo para crear su contraseña."
      submitLabel="Enviar invitación"
      action={(data) =>
        inviteStaffAction(projectId, {
          name: data.get("name"),
          email: data.get("email"),
          role: data.get("role"),
          projectIds: data.getAll("projectIds"),
        })
      }
    >
      <TextField label="Nombre" name="name" />
      <TextField label="Correo" name="email" type="email" />
      <RoleAndProjects projects={activeProjects} />
    </FormDialog>
  );
}

/** Al editar se ven los proyectos activos y, además, los inactivos que el usuario ya tiene. */
export function EditStaffForm({
  projectId,
  user,
  activeProjects,
}: {
  projectId: string;
  user: StaffRow;
  activeProjects: ProjectChoice[];
}) {
  const kept = user.projects.filter((p) => !p.active);
  const choices = [...activeProjects, ...kept].sort((a, b) => a.name.localeCompare(b.name, "es"));
  return (
    <FormDialog
      trigger={
        <Button variant="ghost" size="icon" aria-label={`Editar a ${user.name}`}>
          <Pencil />
        </Button>
      }
      title={`Editar a ${user.name}`}
      description={user.email}
      action={(data) =>
        updateStaffAction(projectId, user.id, {
          role: data.get("role"),
          active: data.get("active") === "true",
          projectIds: data.getAll("projectIds"),
        })
      }
    >
      <RoleAndProjects
        projects={choices}
        defaultRole={user.role}
        defaultProjectIds={user.projects.map((p) => p.id)}
      />
      <SelectField
        label="Estado"
        name="active"
        options={[
          { value: "true", label: "Activo" },
          { value: "false", label: "Desactivado" },
        ]}
        defaultValue={String(user.status !== "disabled")}
        hint="Un usuario desactivado no puede entrar y se cierran sus sesiones."
      />
    </FormDialog>
  );
}

export function SendResetLinkButton({ projectId, user }: { projectId: string; user: StaffRow }) {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);

  return (
    <span className="inline-flex items-center gap-2">
      <Button
        variant="ghost"
        size="icon"
        disabled={pending || user.status === "disabled"}
        aria-label={`Enviar enlace para restablecer contraseña a ${user.name}`}
        title="Enviar enlace para restablecer contraseña"
        onClick={() =>
          startTransition(async () => {
            const result = await sendStaffPasswordResetAction(projectId, user.id);
            setMessage(result.ok ? "Enlace enviado." : result.error);
          })
        }
      >
        <KeyRound />
      </Button>
      {message ? (
        <span role="status" className="text-xs text-muted-foreground">
          {message}
        </span>
      ) : null}
    </span>
  );
}
