import { z } from "zod";

const projectName = z
  .string("Escribe el nombre.")
  .trim()
  .min(1, "Escribe el nombre del proyecto.")
  .max(80, "El nombre es demasiado largo.");

export const createProjectSchema = z.object({
  name: projectName,
  nit: z
    .string("Escribe el NIT.")
    .trim()
    .regex(/^\d{6,15}$/, "Escribe el NIT sin puntos ni dígito de verificación."),
});

export const updateProjectSchema = z.object({
  name: projectName,
  status: z.enum(["active", "inactive"], "Elige el estado."),
});
