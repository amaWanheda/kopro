import { z } from "zod";

/**
 * Ingreso del residente: cédula Y apartamento (ambos), más el código por
 * WhatsApp. Pedir los dos datos evita que alguien con solo el número de
 * apartamento (o solo una cédula) dispare códigos a un tercero.
 */
export const identifySchema = z.object({
  cedula: z
    .string()
    .trim()
    .regex(/^\d{6,10}$/, "Escribe tu cédula sin puntos (6 a 10 dígitos)."),
  /** Opcional: hay conjuntos sin torres. */
  tower: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[0-9A-Z]{0,3}$/, "Escribe la torre o déjala vacía si tu conjunto no tiene torres.")
    .transform((v) => (v === "" ? null : v)),
  unit: z.string().trim().regex(/^\d{1,5}$/, "Escribe el número del apartamento."),
});

export type IdentifyInput = z.infer<typeof identifySchema>;

export const otpSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, "El código tiene 6 dígitos."),
});

export const resendSchema = z.object({
  channel: z.enum(["whatsapp", "sms"]),
});
