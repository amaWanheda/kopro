import "server-only";

import { and, gte, lte, min } from "drizzle-orm";
import Decimal from "decimal.js";
import { z } from "zod";

import { ibcNotices, ibcRates } from "@/db/schema";
import { toBogotaDay } from "@/lib/dates";
import { lateRateFromIbc } from "@/lib/late-rate";

import { recordSystemAudit } from "./audit";
import type { Db } from "./auth/types";
import { safeErrorDetail } from "./errors";
import { withNamedLocks } from "./named-lock";
import { inTransaction } from "./transaction";

/**
 * Sincronización diaria del IBC (interés bancario corriente) desde los datos
 * abiertos de la Superfinanciera en datos.gov.co (API de Socrata). Solo la
 * modalidad «CONSUMO Y ORDINARIO», que es la base de la tasa de mora.
 *
 * - Guarda el IBC del mes en curso, el del siguiente si ya está publicado y los
 *   que falten desde el primer mes registrado.
 * - Nunca sobrescribe un valor existente: si el oficial difiere, deja un aviso
 *   para la administración con los dos valores.
 * - Idempotente: un IBC por mes (llave primaria), un aviso por tipo y mes
 *   (único), y las ejecuciones simultáneas se serializan con un bloqueo.
 * - Ante datos inválidos, duplicados contradictorios o fallo de red no guarda
 *   nada y registra el error.
 */

export const IBC_DATASET_URL = "https://www.datos.gov.co/resource/pare-7x5i.json";
export const IBC_MODALITY = "CONSUMO Y ORDINARIO";

/** Espera máxima de la respuesta de datos.gov.co. */
const FETCH_TIMEOUT_MS = 20_000;
/** Registros pedidos de una vez: sobra para años de meses. */
const PAGE_LIMIT = 1_000;
const SYNC_LOCK = "ibc-sync";

/** IBC oficial de un mes, ya validado. */
export type OfficialIbc = {
  /** Primer día del mes: `2026-12-01`. */
  month: string;
  /** % efectivo anual exacto: `"19.51"`. */
  ratePct: string;
  resolution: string;
  validFrom: string;
  validTo: string;
};

export type IbcSyncResult =
  | { status: "ok"; recorded: string[]; mismatched: string[]; unchanged: string[] }
  | { status: "error"; reason: string };

/** Datos de la fuente que no se pueden usar: no se guarda nada. */
export class IbcSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IbcSourceError";
  }
}

/** `2026-12-01T00:00:00.000` (fecha flotante de Socrata) → `2026-12-01`, si la fecha existe. */
const floatingDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T00:00:00(\.000)?$/, "fecha con formato inesperado")
  .transform((v) => v.slice(0, 10))
  .refine((d) => new Date(`${d}T00:00:00Z`).toISOString().startsWith(d), "fecha inexistente");

/** `"19.51%"` → `"19.51"`: hasta 4 decimales, mayor que 0 y hasta 100. */
const percent = z
  .string()
  .trim()
  .regex(/^\d{1,3}([.,]\d{1,4})?\s?%$/, "porcentaje con formato inesperado")
  .transform((v) => new Decimal(v.replace("%", "").replace(",", ".").trim()).toFixed())
  .refine((v) => new Decimal(v).gt(0) && new Decimal(v).lte(100), "porcentaje fuera de rango");

const recordSchema = z.object({
  resolucion: z.string().trim().regex(/^[0-9A-Za-z-]{1,20}$/, "resolución inválida"),
  fecha_resolucion: floatingDay,
  vigencia_desde: floatingDay,
  vigencia_hasta: floatingDay,
  interes_bancario_corriente: percent,
  modalidad: z.literal(IBC_MODALITY),
});

const responseSchema = z.array(recordSchema);

/** Último día del mes de `day`. */
function lastDayOfMonth(day: string): string {
  const [y, m] = day.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** Primer día del mes siguiente al de `day`. */
function nextMonth(day: string): string {
  const [y, m] = day.split("-").map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
}

/**
 * Valida la respuesta de datos.gov.co y la deja como un IBC por mes. Falla
 * (`IbcSourceError`) si algo no cuadra: un registro con otro formato, una
 * vigencia que no es exactamente un mes completo o dos valores distintos para
 * el mismo mes. Nunca devuelve datos a medias.
 */
export function parseIbcResponse(body: unknown): Map<string, OfficialIbc> {
  const parsed = responseSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new IbcSourceError(`Respuesta inválida de datos.gov.co: ${issue?.path.join(".") ?? ""} ${issue?.message ?? ""}`.trim());
  }
  const months = new Map<string, OfficialIbc>();
  for (const r of parsed.data) {
    const from = r.vigencia_desde;
    if (!from.endsWith("-01") || r.vigencia_hasta !== lastDayOfMonth(from)) {
      throw new IbcSourceError(`Vigencia que no cubre un mes completo: ${from} a ${r.vigencia_hasta} (resolución ${r.resolucion}).`);
    }
    const item: OfficialIbc = {
      month: from,
      ratePct: r.interes_bancario_corriente,
      resolution: r.resolucion,
      validFrom: from,
      validTo: r.vigencia_hasta,
    };
    const seen = months.get(from);
    if (seen && !new Decimal(seen.ratePct).eq(item.ratePct)) {
      throw new IbcSourceError(
        `Datos contradictorios para ${from.slice(0, 7)}: ${seen.ratePct} % (resolución ${seen.resolution}) y ${item.ratePct} % (resolución ${item.resolution}).`,
      );
    }
    if (!seen) months.set(from, item);
  }
  return months;
}

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/** Pide a datos.gov.co el IBC de consumo y ordinario con vigencia desde `fromMonth`. */
export async function fetchOfficialIbc(fetchFn: FetchFn, fromMonth: string): Promise<Map<string, OfficialIbc>> {
  const params = new URLSearchParams({
    $where: `modalidad = '${IBC_MODALITY}' AND vigencia_desde >= '${fromMonth}T00:00:00'`,
    $order: "vigencia_desde ASC",
    $limit: String(PAGE_LIMIT),
  });
  let response: Response;
  try {
    response = await fetchFn(`${IBC_DATASET_URL}?${params.toString()}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (error) {
    // Error de red o de tiempo de espera: sin datos personales, se puede registrar su mensaje.
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : safeErrorDetail(error);
    throw new IbcSourceError(`No se pudo consultar datos.gov.co: ${detail}`);
  }
  if (!response.ok) throw new IbcSourceError(`datos.gov.co respondió ${response.status}.`);
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new IbcSourceError("datos.gov.co no devolvió un JSON válido.");
  }
  return parseIbcResponse(body);
}

/**
 * Ejecuta la sincronización una vez. Nunca lanza por datos de la fuente: los
 * registra y devuelve `status: "error"` sin haber guardado nada.
 */
export async function syncIbcRates(
  db: Db,
  { fetchFn = fetch, now = new Date() }: { fetchFn?: FetchFn; now?: Date } = {},
): Promise<IbcSyncResult> {
  const currentMonth = `${toBogotaDay(now).slice(0, 7)}-01`;
  const upTo = nextMonth(currentMonth);
  const [first] = await db.select({ month: min(ibcRates.month) }).from(ibcRates);
  const fromMonth = first?.month && first.month < currentMonth ? first.month : currentMonth;

  let official: Map<string, OfficialIbc>;
  try {
    official = await fetchOfficialIbc(fetchFn, fromMonth);
  } catch (error) {
    const reason = error instanceof IbcSourceError ? error.message : safeErrorDetail(error);
    console.error(`[ibc] sincronización fallida, no se guardó nada: ${reason}`);
    return { status: "error", reason };
  }
  const wanted = [...official.values()].filter((o) => o.month >= fromMonth && o.month <= upTo);

  try {
    return await saveOfficial(db, wanted, fromMonth, upTo, now);
  } catch (error) {
    // La transacción se revirtió completa: no queda nada a medias.
    const reason = safeErrorDetail(error);
    console.error(`[ibc] sincronización fallida al guardar, no se guardó nada: ${reason}`);
    return { status: "error", reason };
  }
}

async function saveOfficial(
  db: Db,
  wanted: readonly OfficialIbc[],
  fromMonth: string,
  upTo: string,
  fetchedAt: Date,
): Promise<IbcSyncResult> {
  return inTransaction(db, (tx) =>
    // Serializa ejecuciones simultáneas: la segunda ve lo que guardó la primera.
    withNamedLocks(tx, [SYNC_LOCK], async () => {
      const existing = await tx
        .select({ month: ibcRates.month, ratePct: ibcRates.ratePct, source: ibcRates.source })
        .from(ibcRates)
        .where(and(gte(ibcRates.month, fromMonth), lte(ibcRates.month, upTo)))
        .for("update");
      const byMonth = new Map(existing.map((r) => [r.month, r]));
      const notices = await tx
        .select({ kind: ibcNotices.kind, month: ibcNotices.month })
        .from(ibcNotices)
        .where(and(gte(ibcNotices.month, fromMonth), lte(ibcNotices.month, upTo)));
      const noticed = new Set(notices.map((n) => `${n.kind}:${n.month}`));

      const result = { status: "ok" as const, recorded: [] as string[], mismatched: [] as string[], unchanged: [] as string[] };
      for (const o of wanted) {
        const current = byMonth.get(o.month);
        if (!current) {
          await tx.insert(ibcRates).values({
            month: o.month,
            ratePct: o.ratePct,
            source: "automatic",
            resolution: o.resolution,
            validFrom: o.validFrom,
            validTo: o.validTo,
            fetchedAt,
            recordedBy: null,
          });
          await recordSystemAudit(tx, {
            projectId: null,
            action: "ibc_rate.recorded",
            entityType: "ibc_rate",
            entityId: o.month,
            after: {
              ratePct: o.ratePct,
              source: "automatic",
              lateRatePct: lateRateFromIbc(o.ratePct),
              resolution: o.resolution,
              validFrom: o.validFrom,
              validTo: o.validTo,
              fetchedAt: fetchedAt.toISOString(),
            },
          });
          if (!noticed.has(`recorded:${o.month}`)) {
            await tx.insert(ibcNotices).values({
              kind: "recorded",
              month: o.month,
              officialPct: o.ratePct,
              resolution: o.resolution,
            });
          }
          result.recorded.push(o.month);
        } else if (!new Decimal(current.ratePct).eq(o.ratePct)) {
          // Nunca se sobrescribe: el registrado sigue rigiendo y la administración decide.
          if (!noticed.has(`mismatch:${o.month}`)) {
            await tx.insert(ibcNotices).values({
              kind: "mismatch",
              month: o.month,
              officialPct: o.ratePct,
              recordedPct: current.ratePct,
              resolution: o.resolution,
            });
          }
          result.mismatched.push(o.month);
        } else {
          result.unchanged.push(o.month);
        }
      }
      return result;
    }),
  );
}
