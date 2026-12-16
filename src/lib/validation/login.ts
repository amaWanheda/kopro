import { z } from "zod";

/** Ingreso del residente: por cédula o por torre + apartamento. */
export const identifySchema = z.discriminatedUnion("method", [
  z.object({
    method: z.literal("cedula"),
    cedula: z
      .string()
      .trim()
      .regex(/^\d{6,10}$/, "Escribe tu cédula sin puntos (6 a 10 dígitos)."),
  }),
  z.object({
    method: z.literal("apartamento"),
    tower: z.string().trim().regex(/^\d{1,2}$/, "Escribe el número de la torre."),
    unit: z.string().trim().regex(/^\d{2,4}$/, "Escribe el número del apartamento."),
  }),
]);

export type IdentifyInput = z.infer<typeof identifySchema>;

export const otpSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, "El código tiene 6 dígitos."),
});
