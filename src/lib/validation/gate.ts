import { z } from "zod";

import {
  GATE_ANNOUNCEMENT_MAX_DAYS,
  GATE_AUTHORIZERS,
  GATE_CARRIER_MAX,
  GATE_NAME_MAX,
  GATE_PACKAGE_DESCRIPTION_MAX,
  GATE_REASON_MAX,
  GATE_VISIT_KINDS,
} from "@/config/gate";

/**
 * Entradas de Portería. Solo los datos que pide la sección: nunca cédula,
 * teléfono ni foto de los visitantes. Los textos van en una sola línea.
 */

const max = (n: number) => `Máximo ${n.toLocaleString("es-CO")} caracteres.`;

/** Texto de una línea: espacios repetidos se juntan y sin saltos de línea. */
const line = (empty: string, limit: number) =>
  z
    .string(empty)
    .transform((v) => v.replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1, empty).max(limit, max(limit)));

/** Texto opcional de una línea: vacío → null. */
const optionalLine = (limit: number) =>
  z
    .string()
    .nullish()
    .transform((v) => (v ?? "").replace(/\s+/g, " ").trim())
    .pipe(z.string().max(limit, max(limit)))
    .transform((v) => (v === "" ? null : v));

/** Placa opcional: en mayúsculas, sin espacios ni guiones (`abc-123` → `ABC123`). Vacía → null. */
export const plateSchema = z
  .string()
  .nullish()
  .transform((v) => (v ?? "").toUpperCase().replace(/[\s-]/g, ""))
  .pipe(z.union([z.literal(""), z.string().regex(/^[A-Z0-9]{2,10}$/, "La placa va con letras y números, máximo 10.")]))
  .transform((v) => (v === "" ? null : v));

const day = (message: string) => z.string(message).regex(/^\d{4}-\d{2}-\d{2}$/, message).refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), message);

const kind = z.enum(GATE_VISIT_KINDS, "Elige si es visita, domicilio o servicio.");
const visitorName = line("Escribe el nombre de la persona o empresa.", GATE_NAME_MAX);
const reason = line("Escribe el motivo.", GATE_REASON_MAX);

export const gateIdSchema = z.uuid("Registro inválido.");
export const lotIdSchema = z.uuid("Elige el lote.");

/** Días entre dos fechas `YYYY-MM-DD` (b − a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** Suma días a una fecha `YYYY-MM-DD`. */
export function addDays(dayValue: string, days: number): string {
  return new Date(Date.parse(`${dayValue}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Anuncio del residente: un día (`endsOn` vacío) o un rango de hasta 30 días.
 * La antelación (hoy hasta 60 días) se comprueba en el servidor, con el día de Bogotá.
 */
export const gateAnnouncementSchema = z
  .object({
    kind,
    visitorName,
    plate: plateSchema,
    startsOn: day("Elige la fecha."),
    endsOn: z
      .string()
      .nullish()
      .transform((v) => (v ? v : null))
      .pipe(day("Elige la fecha final.").nullable()),
  })
  .transform((v) => ({ ...v, endsOn: v.endsOn ?? v.startsOn }))
  .refine((v) => v.endsOn >= v.startsOn, { message: "La fecha final va después de la inicial.", path: ["endsOn"] })
  .refine((v) => daysBetween(v.startsOn, v.endsOn) < GATE_ANNOUNCEMENT_MAX_DAYS, {
    message: `El rango es de máximo ${GATE_ANNOUNCEMENT_MAX_DAYS} días.`,
    path: ["endsOn"],
  });

export type GateAnnouncementInput = z.infer<typeof gateAnnouncementSchema>;

/** Visita no anunciada: sin quién la autorizó no se guarda. */
export const gateWalkInSchema = z.object({
  lotId: lotIdSchema,
  kind,
  visitorName,
  plate: plateSchema,
  authorizedBy: z.enum(GATE_AUTHORIZERS, "Elige quién autorizó la entrada."),
});

export type GateWalkInInput = z.infer<typeof gateWalkInSchema>;

/**
 * No se permitió el ingreso: de un anuncio (toma de él el lote, el tipo y el
 * nombre) o de alguien no anunciado (con lote, tipo y nombre).
 */
export const gateDenialSchema = z.union([
  z.object({ announcementId: gateIdSchema, reason }),
  z.object({ lotId: lotIdSchema, kind, visitorName, plate: plateSchema, reason }),
]);

export type GateDenialInput = z.infer<typeof gateDenialSchema>;

export const gateReasonSchema = z.object({ reason });

export const gatePackageSchema = z.object({
  lotId: lotIdSchema,
  description: line("Describe el paquete.", GATE_PACKAGE_DESCRIPTION_MAX),
  carrier: optionalLine(GATE_CARRIER_MAX),
});

export type GatePackageInput = z.infer<typeof gatePackageSchema>;

export const gateDeliverySchema = z.object({ recipientName: line("Escribe quién lo recibe.", GATE_NAME_MAX) });

export type GateLotQuery = { blockNumber: string; lotNumber: string };

/**
 * Búsqueda de la portería: «4-12», «4 12» o «4·12» es manzana 4, lote 12; lo
 * demás (de 2 a 40 caracteres) busca por nombre en lo de hoy.
 */
export function parseGateQuery(q: string): { lot: GateLotQuery } | { name: string } | { none: true } {
  const text = q.replace(/\s+/g, " ").trim();
  const lot = /^([0-9A-Za-z]{1,5})\s*[-·\s/]\s*([0-9A-Za-z]{1,5})$/.exec(text);
  if (lot) return { lot: { blockNumber: (lot[1] ?? "").toUpperCase(), lotNumber: (lot[2] ?? "").toUpperCase() } };
  if (text.length >= 2 && text.length <= 40) return { name: text };
  return { none: true };
}

export const GATE_HISTORY_VIEWS = ["visitas", "paquetes"] as const;

/** Filtros del historial (`?view=&from=&to=&lot=&kind=&page=`). Un valor inválido se ignora. */
export const gateHistoryFiltersSchema = z.object({
  view: z.enum(GATE_HISTORY_VIEWS).catch("visitas"),
  from: day("").optional().catch(undefined),
  to: day("").optional().catch(undefined),
  lot: z.string().trim().max(12).optional().catch(undefined),
  kind: kind.optional().catch(undefined),
  page: z.coerce.number().int().min(1).max(100_000).catch(1),
});

export type GateHistoryFilters = z.infer<typeof gateHistoryFiltersSchema>;
