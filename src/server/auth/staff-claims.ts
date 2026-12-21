import { z } from "zod";

import { STAFF_ROLES } from "@/config/roles";

/**
 * `app_metadata` de un usuario de la administración (solo lo escribe el
 * servidor). El superadmin no tiene proyecto fijo, solo el que tenga activo; los
 * demás siempre tienen uno. Ni un residente ni un usuario desactivado cumplen
 * este esquema.
 */
export const staffMetadataSchema = z.discriminatedUnion("role", [
  z.object({
    role: z.literal("superadmin"),
    project_id: z.null().optional().transform(() => null),
    /** Proyecto elegido en el selector del panel. */
    active_project_id: z.uuid().nullish().transform((v) => v ?? null),
    name: z.string().min(1),
    disabled: z.literal(false).optional(),
  }),
  z.object({
    role: z.enum(STAFF_ROLES).exclude(["superadmin"]),
    project_id: z.uuid(),
    name: z.string().min(1),
    disabled: z.literal(false).optional(),
  }),
]);

export type StaffMetadata = z.infer<typeof staffMetadataSchema>;
