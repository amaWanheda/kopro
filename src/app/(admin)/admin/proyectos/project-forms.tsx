"use client";

import { Pencil, Plus } from "lucide-react";

import { FormDialog, SelectField, TextField } from "@/components/admin/form-dialog";
import { Button } from "@/components/ui/button";
import type { ProjectRow } from "@/server/projects";

import { createProjectAction, updateProjectAction } from "./actions";

export function CreateProjectForm() {
  return (
    <FormDialog
      trigger={
        <Button>
          <Plus /> Crear proyecto
        </Button>
      }
      title="Crear proyecto"
      description="Queda activo."
      action={(data) => createProjectAction(Object.fromEntries(data))}
    >
      <TextField label="Nombre" name="name" />
      <TextField
        label="NIT"
        name="nit"
        inputMode="numeric"
        hint="Sin puntos ni dígito de verificación. No se puede cambiar después."
      />
    </FormDialog>
  );
}

export function EditProjectForm({ project }: { project: ProjectRow }) {
  return (
    <FormDialog
      trigger={
        <Button variant="ghost" size="icon" aria-label={`Editar ${project.name}`}>
          <Pencil />
        </Button>
      }
      title="Editar proyecto"
      action={(data) => updateProjectAction(project.id, Object.fromEntries(data))}
    >
      <TextField label="Nombre" name="name" defaultValue={project.name} />
      <SelectField
        label="Estado"
        name="status"
        options={[
          { value: "active", label: "Activo" },
          { value: "inactive", label: "Inactivo" },
        ]}
        defaultValue={project.status}
        hint="Si está inactivo, sus residentes y usuarios no pueden ingresar."
      />
    </FormDialog>
  );
}
