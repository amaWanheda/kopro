"use client";

import { useState, useTransition } from "react";
import { KeyRound, Pencil, UserPlus } from "lucide-react";

import { FormDialog, optionsOf, SelectField, TextField } from "@/components/admin/form-dialog";
import { Button } from "@/components/ui/button";
import { STAFF_ROLE_LABELS, STAFF_ROLES } from "@/config/roles";
import type { StaffRow } from "@/server/staff";

import { inviteStaffAction, sendStaffPasswordResetAction, updateStaffAction } from "./actions";

const roles = optionsOf(STAFF_ROLES, STAFF_ROLE_LABELS);
const ROLE_HINT =
  "Superadministración gestiona todos los proyectos y los usuarios. Consejo solo consulta. Contaduría consulta y exporta.";

export function InviteStaffForm({ projectId }: { projectId: string }) {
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
      action={(data) => inviteStaffAction(projectId, Object.fromEntries(data))}
    >
      <TextField label="Nombre" name="name" />
      <TextField label="Correo" name="email" type="email" />
      <SelectField label="Rol" name="role" placeholder="Elige" options={roles} hint={ROLE_HINT} />
    </FormDialog>
  );
}

export function EditStaffForm({ projectId, user }: { projectId: string; user: StaffRow }) {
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
        })
      }
    >
      <SelectField label="Rol" name="role" options={roles} defaultValue={user.role} hint={ROLE_HINT} />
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
