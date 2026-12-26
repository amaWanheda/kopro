import { z } from "zod";

/** Igual que en la base: mayúsculas y sin ceros a la izquierda ("04" → "4"). */
export const lotPart = (message: string) =>
  z
    .string(message)
    .trim()
    .toUpperCase()
    .transform((v) => v.replace(/^0+/, ""))
    .pipe(z.string().regex(/^[1-9A-Z][0-9A-Z]{0,4}$/, message));

/** Ingreso del residente: proyecto, manzana, lote y cédula. */
export const residentLoginSchema = z.object({
  /** Solo valida el formato; que exista y esté activo se comprueba en el servidor. */
  projectId: z.uuid("Elige tu proyecto de la lista."),
  blockNumber: lotPart("Escribe el número de la manzana."),
  lotNumber: lotPart("Escribe el número del lote."),
  cedula: z
    .string()
    .trim()
    .regex(/^\d{6,10}$/, "Escribe tu cédula sin puntos (6 a 10 dígitos)."),
});

export type ResidentLoginInput = z.infer<typeof residentLoginSchema>;

export const staffEmailSchema = z
  .string("Escribe tu correo.")
  .trim()
  .toLowerCase()
  .max(254, "Escribe un correo válido.")
  .pipe(z.email("Escribe un correo válido."));

/** Ingreso de la administración: correo y contraseña. */
export const staffLoginSchema = z.object({
  email: staffEmailSchema,
  password: z.string("Escribe tu contraseña.").min(1, "Escribe tu contraseña.").max(200),
});

export const DATA_CONSENT_REQUIRED = "Para continuar, autoriza el tratamiento de tus datos personales.";

/** Autorización del residente: la casilla marcada y la versión de la política que se le mostró. */
export const dataConsentSchema = z.object({
  accepted: z.literal(true, DATA_CONSENT_REQUIRED),
  version: z.string().trim().min(1).max(100),
});
