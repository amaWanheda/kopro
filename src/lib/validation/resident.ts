import { z } from "zod";

import { DATA_CONSENT_CHANNELS } from "@/config/consent";
import { RESIDENT_RELATIONS } from "@/config/lots";
import { todayInBogota } from "@/lib/dates";

import { staffEmailSchema } from "./login";

export const cedulaSchema = z
  .string("Escribe la cédula.")
  .trim()
  .regex(/^\d{6,10}$/, "Escribe la cédula sin puntos (6 a 10 dígitos).");

const emptyToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : (v ?? null));

/** Celular colombiano de 10 dígitos o número internacional con `+`. Devuelve E.164. */
export const phoneSchema = z.preprocess(
  emptyToNull,
  z
    .string()
    .transform((v) => v.replace(/[\s()-]/g, ""))
    .transform((v) => (/^3\d{9}$/.test(v) ? `+57${v}` : v))
    .pipe(
      z
        .string()
        .regex(/^\+[1-9]\d{7,14}$/, "Escribe un celular de 10 dígitos o con indicativo (+57…)."),
    )
    .nullable(),
);

export const fullNameSchema = z
  .string("Escribe el nombre.")
  .trim()
  .min(3, "Escribe el nombre completo.")
  .max(120, "El nombre es demasiado largo.");

export const optionalEmailSchema = z.preprocess(emptyToNull, staffEmailSchema.nullable());

export const relationSchema = z.enum(RESIDENT_RELATIONS, "Elige si es propietario o arrendatario.");

/** Lotes elegidos en el selector: el servidor vuelve a comprobar que existan y estén libres. */
export const residentLotsSchema = z
  .array(
    z.object({
      lotId: z.uuid("Elige el lote de la lista."),
      relation: relationSchema,
    }),
    "Asigna al menos un lote.",
  )
  .min(1, "Asigna al menos un lote.")
  .max(50, "Son demasiados lotes para un residente.")
  .refine((items) => new Set(items.map((l) => l.lotId)).size === items.length, "Hay un lote repetido.");

/** Datos de la persona y su autorización de datos, sin los lotes. */
const residentDetails = z.object({
  fullName: fullNameSchema,
  phone: phoneSchema,
  email: optionalEmailSchema,
  /** Día en que el residente autorizó el tratamiento de sus datos (Ley 1581). */
  consentDate: z.iso
    .date("Indica la fecha de la autorización de datos.")
    .refine((d) => d >= "2000-01-01", "Revisa la fecha de la autorización.")
    .refine((d) => d <= todayInBogota(), "La fecha de la autorización no puede ser futura."),
  consentChannel: z.enum(DATA_CONSENT_CHANNELS, "Indica el medio de la autorización de datos."),
});

const residentBase = residentDetails.extend({ lots: residentLotsSchema });

/** Residente nuevo creado desde otro formulario (p. ej. el de Lotes): los mismos campos, sin los lotes. */
export const newResidentSchema = residentDetails.extend({ cedula: cedulaSchema });

/** Reactivar a un residente dado de baja: vuelve con al menos un lote disponible. */
export const reactivateResidentSchema = z.object({ lots: residentLotsSchema });

export const createResidentSchema = newResidentSchema.extend({ lots: residentLotsSchema });

/** Al editar, la cédula en blanco deja la que ya estaba (no se puede mostrar: solo hay un hash). */
export const updateResidentSchema = residentBase.extend({
  cedula: z.preprocess(emptyToNull, cedulaSchema.nullable()),
});

export type CreateResidentInput = z.infer<typeof createResidentSchema>;
export type NewResidentInput = z.infer<typeof newResidentSchema>;
export type UpdateResidentInput = z.infer<typeof updateResidentSchema>;

/** De una cédula (o parte) solo quedan los últimos 4 dígitos: nunca viaja completa en la URL. */
export function residentSearchTerm(value: string): string {
  const term = value.trim().slice(0, 60);
  const digits = term.replace(/[\s.]/g, "");
  return /^\d+$/.test(digits) ? digits.slice(-4) : term;
}

export const residentFiltersSchema = z.object({
  q: z.string().transform(residentSearchTerm).catch(""),
  page: z.coerce.number().int().min(1).max(100_000).catch(1),
  /** Página de la tabla de residentes desactivados. */
  inactivePage: z.coerce.number().int().min(1).max(100_000).catch(1),
});

export type ResidentFilters = z.infer<typeof residentFiltersSchema>;
